/**
 * @simplens/resend
 * 
 * Resend email provider plugin for SimpleNS.
 * Uses Resend API for email delivery.
 */

import {
    z,
    type SimpleNSProvider,
    type ProviderManifest,
    type ProviderConfig,
    type DeliveryResult,
    type RateLimitConfig,
    baseNotificationSchema,
} from '@simplens/sdk';
import { Resend } from 'resend';

/**
 * Attachment interface for embedded images
 * Note: Resend expects `content` as base64 string, not Buffer
 */
interface ImageAttachment {
    filename: string;
    content: string;  // base64 encoded string
    contentId: string;  // CID for embedding in HTML
    contentType: string;
}

/**
 * Result of extracting base64 images from HTML
 */
interface ExtractedImages {
    html: string;
    attachments: ImageAttachment[];
}

/**
 * Extracts base64 encoded images from HTML and converts them to CID attachments.
 * This is necessary because most email clients block inline base64 images.
 * 
 * @param html - The HTML content containing base64 images
 * @returns Object with processed HTML (cid: references) and attachments array
 */
function extractBase64Images(html: string): ExtractedImages {
    const attachments: ImageAttachment[] = [];

    // Regex to match base64 image data URIs in img src attributes
    // Matches: <img ... src="data:image/TYPE;base64,DATA" ...>
    const base64ImageRegex = /<img([^>]*)\ssrc=["']data:(image\/(\w+));base64,([^"']+)["']([^>]*)>/gi;

    let imageIndex = 0;
    const timestamp = Date.now();
    const processedHtml = html.replace(base64ImageRegex, (match, before, mimeType, extension, base64Data, after) => {
        const contentId = `embedded-image-${imageIndex}-${timestamp}`;
        const filename = `image-${imageIndex}.${extension}`;

        attachments.push({
            filename,
            content: base64Data,  // Keep as base64 string for Resend
            contentId,
            contentType: mimeType,
        });

        imageIndex++;
        return `<img${before} src="cid:${contentId}"${after}>`;
    });

    return { html: processedHtml, attachments };
}

/**
 * Replaces template variables in a string using multiple common patterns.
 * 
 * Supported patterns:
 * - {{variable}} - Handlebars/Mustache style
 * - ${variable}  - ES6 template literal style
 * - {variable}   - Simple brace style
 * - $variable    - Shell/PHP style (word characters only)
 * 
 * @param template - The template string containing variables
 * @param variables - Record of variable names to values
 * @returns The template with all variables replaced
 */
function replaceTemplateVariables(
    template: string,
    variables: Record<string, unknown>
): string {
    let result = template;

    // Define all supported patterns with their regex
    // Order matters: more specific patterns first to avoid partial matches
    const patterns = [
        /\{\{(\w+)\}\}/g,  // {{variable}}
        /\$\{(\w+)\}/g,    // ${variable}
        /\{(\w+)\}/g,      // {variable}
        /\$(\w+)/g,        // $variable
    ];

    for (const pattern of patterns) {
        result = result.replace(pattern, (match, varName) => {
            if (varName in variables) {
                return String(variables[varName]);
            }
            return match; // Leave unmatched patterns as-is
        });
    }

    return result;
}

// Define your schemas
const recipientSchema = z.object({
    user_id: z.string(),
    email: z.string().email()
});

const htmlSchema = z.string().refine(
    (value) => {
        // Check if string contains at least one HTML tag
        const htmlTagPattern = /<[a-z][\s\S]*>/i;
        return htmlTagPattern.test(value);
    },
    { message: 'Invalid HTML: must contain at least one HTML tag' }
);

const contentSchema = z.object({
    subject: z.string(),
    html: htmlSchema,
});

const notificationSchema = baseNotificationSchema.extend({
    channel: z.literal('email'),
    recipient: recipientSchema,
    content: contentSchema,
    created_at: z.coerce.date(),
});

type Notification = z.infer<typeof notificationSchema>;

class ResendProvider implements SimpleNSProvider<Notification> {
    private config: ProviderConfig | null = null;
    private from_email: string = '';
    private resend: Resend | null = null;

    readonly manifest: ProviderManifest = {
        name: '@simplens/resend',
        version: '1.0.0',
        channel: 'email',
        displayName: 'Resend',
        description: 'Send notifications via Resend',
        author: 'Adhish Krishna S',
        homepage: '',
        requiredCredentials: ["RESEND_API_KEY", "FROM_EMAIL"],
    };

    getNotificationSchema() {
        return notificationSchema;
    }

    getRecipientSchema() {
        return recipientSchema;
    }

    getContentSchema() {
        return contentSchema;
    }

    getRateLimitConfig(): RateLimitConfig {
        const options = this.config?.options as Record<string, unknown> | undefined;
        const rateLimit = options?.rateLimit as { maxTokens?: number; refillRate?: number; refillInterval?: 'second' | 'minute' | 'hour' | 'day' } | undefined;

        return {
            maxTokens: rateLimit?.maxTokens || 100, //default set to 100 emails / day for free tier
            refillRate: rateLimit?.refillRate || 100,
            refillInterval: rateLimit?.refillInterval || 'day'
        };
    }

    async initialize(config: ProviderConfig): Promise<void> {
        this.config = config;
        const api_key = config.credentials['RESEND_API_KEY'];
        const from_email = config.credentials['FROM_EMAIL'];
        if (!api_key || !from_email) {
            throw new Error('RESEND_API_KEY and FROM_EMAIL are required');
        }
        this.from_email = from_email;
        this.resend = new Resend(api_key);
        console.log(`[ResendProvider] Initialized with from_email: ${from_email}`);
    }

    async healthCheck(): Promise<boolean> {
        return this.config !== null && this.resend !== null;
    }

    async send(notification: Notification): Promise<DeliveryResult> {
        if (!this.resend) {
            return {
                success: false,
                error: { code: 'NOT_INITIALIZED', message: 'Resend client not initialized', retryable: false },
            };
        }

        try {
            let htmlContent = notification.content.html;
            let subject = notification.content.subject;

            // Replace template variables if provided
            if (notification.variables) {
                htmlContent = replaceTemplateVariables(htmlContent, notification.variables);
                subject = replaceTemplateVariables(subject, notification.variables);
            }

            // Extract base64 images and convert to attachments
            const { html, attachments } = extractBase64Images(htmlContent);

            // Build the email payload
            const emailPayload: Parameters<typeof this.resend.emails.send>[0] = {
                from: this.from_email,
                to: notification.recipient.email,
                subject: subject,
                html: html,
            };

            // Add attachments if any base64 images were found
            if (attachments.length > 0) {
                emailPayload.attachments = attachments.map(att => ({
                    filename: att.filename,
                    content: att.content,
                    contentId: att.contentId,  // Required for CID embedding
                }));
            }

            const response = await this.resend.emails.send(emailPayload);

            if (response.error) {
                console.error(`[ResendProvider] Send failed:`, response.error);

                // Determine if retryable based on error type
                const nonRetryablePatterns = [
                    'validation',
                    'invalid',
                    'unauthorized',
                    'forbidden',
                ];

                const errorMessage = response.error.message || 'Unknown error';
                const retryable = !nonRetryablePatterns.some(p =>
                    errorMessage.toLowerCase().includes(p.toLowerCase())
                );

                return {
                    success: false,
                    error: {
                        code: response.error.name || 'SEND_FAILED',
                        message: errorMessage,
                        retryable,
                    },
                };
            }

            console.log(`[ResendProvider] Email sent: ${response.data?.id} to ${notification.recipient.email}`);

            return {
                success: true,
                messageId: response.data?.id,
                providerResponse: response.data,
            };
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : 'Unknown error';

            // Determine if retryable
            const nonRetryablePatterns = [
                'validation',
                'invalid',
                'unauthorized',
                'forbidden',
                'api key',
            ];

            const retryable = !nonRetryablePatterns.some(p =>
                errorMessage.toLowerCase().includes(p.toLowerCase())
            );

            console.error(`[ResendProvider] Send failed:`, err);

            return {
                success: false,
                error: {
                    code: 'SEND_FAILED',
                    message: errorMessage,
                    retryable,
                },
            };
        }
    }

    async shutdown(): Promise<void> {
        this.config = null;
        this.resend = null;
        console.log('[ResendProvider] Shutdown complete');
    }
}

// Export the provider class as default
export default ResendProvider;

// Export types
export type { Notification as ResendNotification };

// Export a factory function for convenience
export function createProvider(): ResendProvider {
    return new ResendProvider();
}

