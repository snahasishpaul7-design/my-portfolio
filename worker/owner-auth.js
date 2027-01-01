import { DurableObject } from "cloudflare:workers";
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: encoder.encode(salt), iterations: 100000, hash: "SHA-256"
  }, key, 256));
}

function equal(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export class OwnerAuth extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
  }

  async verify(password) {
    if (!password || password.length > 256) return false;
    const saved = await this.storage.get("password");
    if (!saved) return equal(password, this.env.UPLOAD_PASSWORD);
    const digest = await passwordHash(password, saved.salt);
    return equal(digest, saved.digest);
  }

  async login(password) {
    if (!await this.verify(password)) return { authorized: false };
    const token = crypto.randomUUID() + crypto.randomUUID();
    const expires = Date.now() + 600000;
    const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
    await this.storage.put("session", { digest, expires });
    await this.storage.setAlarm(expires);
    return { authorized: true, token, expires };
  }

  async checkSession(token) {
    const session = await this.storage.get("session");
    if (typeof token !== "string" || !token || !session || session.expires <= Date.now()) return false;
    const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
    return equal(digest, session.digest);
  }

  async alarm() {
    const session = await this.storage.get("session");
    if (session && session.expires <= Date.now()) await this.storage.delete("session");
  }

  async fetch(request) {
    const { action, password } = await request.json();
    return this.ctx.blockConcurrencyWhile(async () => {
      if (action === "login") return Response.json(await this.login(password));
      if (action === "session" || action === "logout") {
        const authorized = await this.checkSession(password);
        if (authorized && action === "logout") {
          await this.storage.delete("session");
        }
        return Response.json({ authorized });
      }
      return Response.json({ error: "Unknown action." }, { status: 400 });
    });
  }
}
