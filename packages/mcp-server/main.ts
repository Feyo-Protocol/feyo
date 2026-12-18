import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server";
createServer()
  .connect(new StdioServerTransport())
  .catch(() => {
    process.exitCode = 1;
  });
