import { spawn, ChildProcess } from 'node:child_process';

interface GenerationOptions {
    maxIterations?: number;
    stopOnEmpty?: number;
    delay?: number;
}

class CopilotClient {
    private server: ChildProcess | null = null;
    private requestId = 0;
    private pending = new Map<number, (result: any) => void>();
    private buffer = '';

    // #region Initialization
    async init(): Promise<void> {
        this.server = spawn('node', ['./node_modules/@github/copilot-language-server/dist/language-server.js', '--stdio']);

        this.server.stderr?.on('data', (data) => {
            console.warn('Server stderr:', data.toString());
        });

        this.server.on('error', (error) => {
            console.error('Server error:', error);
        });

        this.server.stdout?.on('data', (data) => {
            this.buffer += data.toString();
            this.processBuffer();
        });

        await new Promise(r => setTimeout(r, 2000));

        console.log('\nInitializing...');
        const initResult = await this.request('initialize', {
            processId: process.pid,
            capabilities: {
                textDocument: {
                    completion: {
                        completionItem: {
                            snippetSupport: true
                        }
                    }
                }
            },
            initializationOptions: {
                editorInfo: {
                    name: 'vscode',
                    version: '1.80.0'
                },
                editorPluginInfo: {
                    name: 'copilot-node-client',
                    version: '1.0.0'
                }
            },
            clientInfo: { name: 'copilot-client', version: '1.0.0' }
        });
        console.log('\nInit result:', initResult);

        this.notify('initialized', {});

        console.log('Checking status...');
        const status = await this.request('checkStatus', {});
        console.log('Status result:', status);

        if (!status || status.status !== 'OK') {
            console.log('Need to authenticate...');
            const auth = await this.request('signInInitiate', {});
            console.log(`Visit: ${auth.verificationUri}`);
            console.log(`Code: ${auth.userCode}`);

            console.log('Waiting for authentication...');
            while (true) {
                await new Promise(r => setTimeout(r, 5000));
                try {
                    const result = await this.request('signInConfirm', {
                        userRequestId: auth.userRequestId
                    });
                    if (result && result.status === 'OK') {
                        console.log('Authenticated successfully!');
                        break;
                    }
                } catch (e) {
                    console.log('Auth check failed, retrying...');
                }
            }
        } else {
            console.log('Already authenticated!');
        }
    }

    // #region Buffer Processing
    private processBuffer(): void {
        while (true) {
            const headerMatch = this.buffer.match(/Content-Length: (\d+)\r?\n\r?\n/);
            if (!headerMatch) break;

            const contentLength = parseInt(headerMatch[1]!);
            const headerEnd = headerMatch.index! + headerMatch[0].length;

            if (this.buffer.length < headerEnd + contentLength) {
                break;
            }

            const jsonStr = this.buffer.substring(headerEnd, headerEnd + contentLength);
            this.buffer = this.buffer.substring(headerEnd + contentLength);

            try {
                const msg = JSON.parse(jsonStr);
                console.log('\nReceived:', msg);

                if (msg.id && this.pending.has(msg.id)) {
                    this.pending.get(msg.id)!(msg.result || msg.error);
                    this.pending.delete(msg.id);
                }
            } catch (e) {
                console.log('Parse error:', e, 'JSON:', jsonStr);
            }
        }
    }

    // #region Simple Completion
    async complete(code: string): Promise<string> {
        const uri = 'file:///temp.txt';

        this.notify('textDocument/didOpen', {
            textDocument: {
                uri,
                languageId: 'plaintext',
                version: 1,
                text: code
            }
        });

        const result = await this.request('getCompletions', {
            doc: {
                version: 1,
                uri,
                position: {
                    line: code.split('\n').length - 1,
                    character: code.split('\n').pop()?.length || 0
                }
            }
        });

        this.notify('textDocument/didClose', {
            textDocument: { uri }
        });

        return result?.completions?.[0]?.text || '';
    }

    // #region Chat-Style Code Generation
    async generateCode(prompt: string, options: GenerationOptions = {}): Promise<string> {
        const { maxIterations = 30, stopOnEmpty = 3, delay = 300 } = options;

        // Start with just the prompt - let Copilot decide the format
        let fullContent = prompt + '\n\n';
        let generatedContent = '';
        let emptyCount = 0;

        console.log(`\nGenerating content for: "${prompt}"`);

        for (let i = 0; i < maxIterations; i++) {
            const completion = await this.complete(fullContent);

            if (!completion || completion.trim() === '') {
                emptyCount++;
                console.log(`Empty response ${emptyCount}/${stopOnEmpty}`);

                if (emptyCount >= stopOnEmpty) {
                    console.log('Stopping: Too many empty responses');
                    break;
                }

                // Try adding a new line to continue
                fullContent += '\n';
                await new Promise(r => setTimeout(r, delay));
                continue;
            }

            emptyCount = 0;
            generatedContent += completion;
            fullContent += completion;

            console.log(`Iteration ${i + 1}: +${completion.length} chars (total: ${generatedContent.length})`);

            // Simple stopping conditions - let natural flow determine end
            if (this.looksComplete(fullContent)) {
                console.log('Content appears complete');
                break;
            }

            await new Promise(r => setTimeout(r, delay));
        }

        console.log(`\nGeneration complete: ${generatedContent.length} characters`);
        return generatedContent.trim();
    }

    // #region Chat Method for Longer Responses  
    // async chat(message: string): Promise<string> {
    //     try {
    //         const conversation = await this.request('conversation/create', {
    //             workDoneToken: `chat-${Date.now()}`,
    //             turns: [{
    //                 role: 'user',
    //                 content: message
    //             }]
    //         });

    //         if (conversation.turns && conversation.turns.length > 1) {
    //             const assistantTurn = conversation.turns.find((turn: any) => turn.role === 'assistant');
    //             if (assistantTurn) {
    //                 return assistantTurn.content || 'No response';
    //             }
    //         }

    //         const response = await this.request('conversation/turn', {
    //             workDoneToken: `turn-${Date.now()}`,
    //             conversationId: conversation.conversationId || conversation.id,
    //             message: {
    //                 content: message,
    //                 role: 'user'
    //             }
    //         });

    //         return response.message?.content || response.content || response.turn?.content || 'No response';

    //     } catch (error) {
    //         console.error('Chat error:', error);
    //         throw error;
    //     }
    // }

    // #region Multi-turn Chat for Complex Generation
    // async generateWithChat(prompt: string): Promise<string> {
    //     try {
    //         // Use chat interface which typically gives longer responses
    //         const enhancedPrompt = `
    //             Please generate complete code for: ${prompt}

    //             Provide a comprehensive implementation with:
    //             - Complete functionality
    //             - Proper structure  
    //             - All necessary parts
    //             - Ready to use

    //             Generate the full implementation:
    //             `;

    //         const response = await this.chat(enhancedPrompt);

    //         // If chat response contains code blocks, extract them
    //         const codeBlocks = this.extractCodeFromResponse(response);
    //         return codeBlocks.length > 0 ? codeBlocks.join('\n\n') : response;

    //     } catch (error) {
    //         console.error('Chat generation failed:', error);
    //         // Fallback to iterative generation
    //         return await this.generateCode(prompt);
    //     }
    // }

    // #region Iterative Generation with Context
    // async generateLong(prompt: string, targetLength = 1000): Promise<string> {
    //     let content = prompt + '\n\n';
    //     let result = '';
    //     let iteration = 0;
    //     const maxIterations = 50;

    //     while (result.length < targetLength && iteration < maxIterations) {
    //         const completion = await this.complete(content);

    //         if (!completion || completion.trim() === '') {
    //             // Try to continue with a prompt
    //             content += '\n// Continue implementation\n';
    //             iteration++;
    //             continue;
    //         }

    //         result += completion;
    //         content += completion;

    //         console.log(`Iteration ${iteration}: ${result.length}/${targetLength} chars`);

    //         // Add small context hints to continue
    //         if (result.length < targetLength) {
    //             content += '\n';
    //         }

    //         iteration++;
    //         await new Promise(r => setTimeout(r, 200));
    //     }

    //     return result.trim();
    // }

    // #region Helper Methods
    private looksComplete(content: string): boolean {
        // Very simple completion check - content feels naturally ended
        const lines = content.trim().split('\n');
        const lastLine = lines[lines.length - 1]?.trim() || '';

        // Some natural ending patterns (but keep it general)
        const endingPatterns = [
            /^}$/, // closing brace
            /;$/, // semicolon
            /\*\/$/, // end comment
            /^$/, // empty line after content
            /<\/\w+>$/, // closing tag
            /^END$|^DONE$|^COMPLETE$/i // explicit endings
        ];

        return endingPatterns.some(pattern => pattern.test(lastLine)) ||
            (lines.length > 20 && lastLine === ''); // Long content ending with empty line
    }

    private extractCodeFromResponse(response: string): string[] {
        // Extract code blocks from markdown-style response
        const codeBlockRegex = /``````/g;
        const matches = [];
        let match;

        while ((match = codeBlockRegex.exec(response)) !== null) {
            matches.push(match[1]);
        }

        return matches.length > 0 ? matches.filter((m): m is string => typeof m === 'string') : [response];
    }

    // #region Request Handling
    private request(method: string, params: any): Promise<any> {
        const id = ++this.requestId;
        this.send({ jsonrpc: '2.0', id, method, params });

        return new Promise((resolve, reject) => {
            this.pending.set(id, resolve);

            setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    reject(new Error(`Request timeout for ${method}`));
                }
            }, 30000);
        });
    }

    private notify(method: string, params: any): void {
        this.send({ jsonrpc: '2.0', method, params });
    }

    private send(data: any): void {
        const msg = JSON.stringify(data);
        const rpc = `Content-Length: ${Buffer.byteLength(msg, 'utf8')}\r\n\r\n${msg}`;
        console.log('\nSending:', data.method || data.id);
        this.server?.stdin?.write(rpc, 'utf8');
    }

    close(): void {
        this.server?.kill();
    }
}

const copilot = new CopilotClient();
export { copilot };
