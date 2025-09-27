import { copilot } from "./utils/copilot";

// Initialize Copilot client
await copilot.init();

const server = Bun.serve({
    port: 3210,
    async fetch(req) {
        const url = new URL(req.url);

        // Health check endpoint
        if (url.pathname === "/api/health" && req.method === "GET") {
            return Response.json({ status: "ok" });
        }

        if (url.pathname === "/api/complete" && req.method === "POST") {
            try {
                const { code } = await req.json() as { code: string };
                if (typeof code !== "string") {
                    return Response.json({ error: "Invalid 'code' parameter" }, { status: 400 });
                }
                const completion = await copilot.complete(code);
                return Response.json({ completion });
            } catch (error) {
                console.error("Error processing /api/complete:", error);
                return Response.json({ error: "Internal Server Error" }, { status: 500 });
            }
        }

        if (url.pathname === "/api/generate" && req.method === "POST") {
            try {
                const { prompt } = await req.json() as { prompt: string };
                if (typeof prompt !== "string") {
                    return Response.json({ error: "Invalid 'prompt' parameter" }, { status: 400 });
                }

                // Use generateCode method (chat API is not working properly)
                const result = await copilot.generateCode(prompt);
                // const result1 = await copilot.generateWithChat(prompt);
                // const result2 = await copilot.generateLong(prompt);

                console.log("Result from generateCode:", result);
                // console.log("Result from generateWithChat:", result1);
                // console.log("Result from generateLong:", result2);

                return Response.json({ result });
            } catch (error) {
                console.error("Error processing /api/generate:", error);
                return Response.json({ error: "Internal Server Error" }, { status: 500 });
            }
        }

        // 404
        return new Response("Not Found", { status: 404 });
    },
});


console.log(`Server running on http://localhost:${server.port}`);

// Cleanup on exit
process.on('SIGINT', () => {
    console.log('\nShutting down...');
    copilot.close();
    process.exit(0);
});