/** The HTTPS server that stands for every host name, one for each browser. */
import { execFile } from "node:child_process";
import { X509Certificate, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Upstreams } from "./upstreams.ts";

async function certificate(): Promise<{ key: string; cert: string }> {
  const dir = await mkdtemp(join(tmpdir(), "tt-gateway-"));
  try {
    const [keyFile, certFile] = [join(dir, "a"), join(dir, "b")];
    await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "2", "-subj", "/CN=test"]);
    return { key: await readFile(keyFile, "utf8"), cert: await readFile(certFile, "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class Gateway {
  /** The servers of the test that is running. */
  upstreams = new Upstreams();
  readonly #server: Server;
  readonly #cert: string;

  private constructor(server: Server, cert: string) {
    this.#server = server;
    this.#cert = cert;
  }

  static async start(): Promise<Gateway> {
    const { key, cert } = await certificate();
    const server = createServer({ key, cert });
    const gateway = new Gateway(server, cert);
    server.on("request", (request, response) => {
      void gateway.#answer(request).then(
        async ({ status, headers, body }) => {
          const bytes = body && Buffer.from(await new Response(body).arrayBuffer());
          // GitHub Pages compresses, but nothing here depends on it.
          response.writeHead(status, { ...Object.fromEntries(headers), ...(bytes && { "content-length": bytes.length }) }).end(request.method === "HEAD" ? undefined : bytes);
        },
        () => request.socket.destroy(),
      );
    });
    server.on("upgrade", (request, socket) => {
      gateway.#note(request, "WebSocket");
      socket.destroy();
    });
    server.on("tlsClientError", (error) => {
      if (/http request/i.test(error.message)) gateway.upstreams.unexpected.push("a request without encryption");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return gateway;
  }

  /** For chromium.launch. */
  get launchOptions() {
    const { port } = this.#server.address() as AddressInfo;
    const key = createHash("sha256").update(new X509Certificate(this.#cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
    return {
      // No name leads anywhere else, so what has no stand-in cannot reach a real server.
      args: [`--host-resolver-rules=MAP * 127.0.0.1:${port}`, `--ignore-certificate-errors-spki-list=${key}`, "--no-proxy-server"],
      env: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => !/proxy/i.test(e[0]) && e[1] !== undefined)),
    };
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  /** Ends the requests of a finished test, the hanging ones too. */
  reset(): void {
    this.#server.closeAllConnections();
    this.upstreams = new Upstreams();
  }

  #note(request: IncomingMessage, kind: string): void {
    const url = `https://${request.headers.host}${request.url}`;
    this.upstreams.seen.push({ from: "browser", method: kind, url, sent: `${url}\n${JSON.stringify(request.rawHeaders)}` });
    this.upstreams.unexpected.push(`${kind} ${url}`);
  }

  async #answer(request: IncomingMessage): Promise<Response> {
    const upstreams = this.upstreams;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const headers = Object.entries(request.headers).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)] as [string, string]]));
    const hasBody = body.length > 0 && !["GET", "HEAD"].includes(request.method!);
    return upstreams.answer(new Request(`https://${request.headers.host}${request.url}`, { method: request.method, headers, ...(hasBody && { body }) }), body.toString("latin1"));
  }
}
