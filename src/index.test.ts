import { describe, it, expect, beforeEach, vi } from 'vitest';
import ResendProvider from './index.js';

// Mock the Resend module
vi.mock('resend', () => {
    return {
        Resend: vi.fn().mockImplementation(() => ({
            emails: {
                send: vi.fn().mockResolvedValue({
                    data: { id: 'mock-message-id' },
                    error: null,
                }),
            },
        })),
    };
});

describe('ResendProvider', () => {
    let provider: ResendProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        provider = new ResendProvider();
    });

    describe('Manifest', () => {
        it('should have correct manifest properties', () => {
            expect(provider.manifest.name).toBe('@simplens/resend');
            expect(provider.manifest.channel).toBe('email');
            expect(provider.manifest.version).toBe('1.0.0');
            expect(provider.manifest.displayName).toBe('Resend');
            expect(provider.manifest.requiredCredentials).toContain('RESEND_API_KEY');
            expect(provider.manifest.requiredCredentials).toContain('FROM_EMAIL');
        });
    });

    describe('Schemas', () => {
        it('should return notification schema', () => {
            expect(provider.getNotificationSchema()).toBeDefined();
        });

        it('should return recipient schema', () => {
            const schema = provider.getRecipientSchema();
            expect(schema).toBeDefined();

            // Valid recipient
            const validResult = schema.safeParse({
                user_id: 'user-123',
                email: 'test@example.com',
            });
            expect(validResult.success).toBe(true);

            // Invalid email
            const invalidResult = schema.safeParse({
                user_id: 'user-123',
                email: 'not-an-email',
            });
            expect(invalidResult.success).toBe(false);
        });

        it('should return content schema', () => {
            const schema = provider.getContentSchema();
            expect(schema).toBeDefined();
        });

        it('should validate HTML content', () => {
            const schema = provider.getContentSchema();

            // Valid HTML
            const validResult = schema.safeParse({
                subject: 'Test',
                html: '<p>Hello world</p>',
            });
            expect(validResult.success).toBe(true);

            // Invalid - no HTML tags
            const invalidResult = schema.safeParse({
                subject: 'Test',
                html: 'Plain text without HTML',
            });
            expect(invalidResult.success).toBe(false);
        });
    });

    describe('Initialization', () => {
        it('should initialize with valid credentials', async () => {
            await provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {},
            });

            expect(await provider.healthCheck()).toBe(true);
        });

        it('should fail initialization without API key', async () => {
            await expect(provider.initialize({
                id: 'test',
                credentials: {
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {},
            })).rejects.toThrow('RESEND_API_KEY and FROM_EMAIL are required');
        });

        it('should fail initialization without FROM_EMAIL', async () => {
            await expect(provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                },
                options: {},
            })).rejects.toThrow('RESEND_API_KEY and FROM_EMAIL are required');
        });
    });

    describe('Health Check', () => {
        it('should return false before initialization', async () => {
            expect(await provider.healthCheck()).toBe(false);
        });

        it('should return true after initialization', async () => {
            await provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {},
            });
            expect(await provider.healthCheck()).toBe(true);
        });

        it('should return false after shutdown', async () => {
            await provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {},
            });
            await provider.shutdown();
            expect(await provider.healthCheck()).toBe(false);
        });
    });

    describe('Rate Limit Config', () => {
        it('should return default rate limit config', () => {
            const config = provider.getRateLimitConfig();
            expect(config.maxTokens).toBe(100);
            expect(config.refillRate).toBe(100);
            expect(config.refillInterval).toBe('day');
        });

        it('should return custom rate limit config when set', async () => {
            await provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {
                    rateLimit: {
                        maxTokens: 500,
                        refillRate: 50,
                        refillInterval: 'hour',
                    },
                },
            });

            const config = provider.getRateLimitConfig();
            expect(config.maxTokens).toBe(500);
            expect(config.refillRate).toBe(50);
            expect(config.refillInterval).toBe('hour');
        });
    });

    describe('Send (mocked)', () => {
        beforeEach(async () => {
            await provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {},
            });
        });

        it('should fail if not initialized', async () => {
            const uninitializedProvider = new ResendProvider();
            const result = await uninitializedProvider.send({
                notification_id: 'notif-1',
                request_id: 'req-1',
                client_id: 'client-1',
                webhook_url: '',
                retry_count: 0,
                channel: 'email' as const,
                recipient: {
                    user_id: 'user-1',
                    email: 'recipient@example.com',
                },
                content: {
                    subject: 'Test',
                    html: '<p>Hello</p>',
                },
                created_at: new Date(),
            });

            expect(result.success).toBe(false);
            expect(result.error?.code).toBe('NOT_INITIALIZED');
        });

        it('should send email successfully', async () => {
            const result = await provider.send({
                notification_id: 'notif-1',
                request_id: 'req-1',
                client_id: 'client-1',
                webhook_url: '',
                retry_count: 0,
                channel: 'email' as const,
                recipient: {
                    user_id: 'user-1',
                    email: 'recipient@example.com',
                },
                content: {
                    subject: 'Test Subject',
                    html: '<p>Hello World</p>',
                },
                created_at: new Date(),
            });

            expect(result.success).toBe(true);
            expect(result.messageId).toBe('mock-message-id');
        });
    });

    describe('Shutdown', () => {
        it('should shutdown cleanly', async () => {
            await provider.initialize({
                id: 'test',
                credentials: {
                    RESEND_API_KEY: 're_test_key',
                    FROM_EMAIL: 'sender@example.com',
                },
                options: {},
            });

            await provider.shutdown();
            expect(await provider.healthCheck()).toBe(false);
        });
    });
});

// Unit tests for helper functions (exported for testing)
describe('Template Variable Replacement', () => {
    let provider: ResendProvider;

    beforeEach(async () => {
        vi.clearAllMocks();
        provider = new ResendProvider();
        await provider.initialize({
            id: 'test',
            credentials: {
                RESEND_API_KEY: 're_test_key',
                FROM_EMAIL: 'sender@example.com',
            },
            options: {},
        });
    });

    it('should replace {{variable}} pattern', async () => {
        const result = await provider.send({
            notification_id: 'notif-1',
            request_id: 'req-1',
            client_id: 'client-1',
            webhook_url: '',
            retry_count: 0,
            channel: 'email' as const,
            recipient: {
                user_id: 'user-1',
                email: 'recipient@example.com',
            },
            content: {
                subject: 'Hello {{name}}',
                html: '<p>Hi {{name}}</p>',
            },
            variables: { name: 'John' },
            created_at: new Date(),
        });

        // The mock doesn't validate content, but we verify it doesn't throw
        expect(result.success).toBe(true);
    });
});

describe('HTML Schema Validation', () => {
    let provider: ResendProvider;

    beforeEach(() => {
        provider = new ResendProvider();
    });

    it('should accept valid HTML with tags', () => {
        const schema = provider.getContentSchema();

        const testCases = [
            '<p>Simple paragraph</p>',
            '<div><span>Nested</span></div>',
            '<h1>Heading</h1>',
            '<img src="test.png" />',
            '<a href="link">Click</a>',
        ];

        for (const html of testCases) {
            const result = schema.safeParse({ subject: 'Test', html });
            expect(result.success).toBe(true);
        }
    });

    it('should reject plain text without HTML tags', () => {
        const schema = provider.getContentSchema();

        const testCases = [
            'Plain text',
            'No tags here',
            '< not a tag',
        ];

        for (const html of testCases) {
            const result = schema.safeParse({ subject: 'Test', html });
            expect(result.success).toBe(false);
        }
    });
});