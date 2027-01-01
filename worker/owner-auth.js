import { DurableObject } from "cloudflare:workers";
import { sendGmailCode } from "./gmail.js";

const ownerEmail = "snahasishpaul7@gmail.com";
const ownerPhone = "01811655601";
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: encoder.encode(salt), iterations: 100000, hash: "SHA-256"
  }, key, 256));
}

async function otpHash(code, nonce, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), {
    name: "HMAC", hash: "SHA-256"
  }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(nonce + ":" + code)));
}

function makeCode() {
  const buffer = new Uint32Array(1);
  do crypto.getRandomValues(buffer); while (buffer[0] >= 4294000000);
  return String(buffer[0] % 1000000).padStart(6, "0");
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
    await this.storage.delete("otp");
    await this.storage.put("session", { digest, expires });
    await this.scheduleCleanup();
    return { authorized: true, token, expires };
  }

  async checkSession(token) {
    const session = await this.storage.get("session");
    if (typeof token !== "string" || !token || !session || session.expires <= Date.now()) return false;
    const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
    return equal(digest, session.digest);
  }

  async scheduleCleanup() {
    const otp = await this.storage.get("otp");
    const session = await this.storage.get("session");
    const next = Math.min(otp?.expires ?? Infinity, session?.expires ?? Infinity);
    if (Number.isFinite(next)) await this.storage.setAlarm(next);
  }

  async codeSecret() {
    if (this.env.RESET_SECRET) return this.env.RESET_SECRET;
    let secret = await this.storage.get("codeSecret");
    if (!secret) {
      secret = hex(crypto.getRandomValues(new Uint8Array(32)));
      await this.storage.put("codeSecret", secret);
    }
    return secret;
  }

  async sendCode() {
    const now = Date.now();
    const quota = await this.storage.get("quota") || { attempts: [], last: 0 };
    quota.attempts = quota.attempts.filter(time => now - time < 3600000);
    if (now - quota.last < 60000 || quota.attempts.length >= 5) {
      return { status: 429, error: "Please wait before requesting another code." };
    }
    const code = makeCode();
    const nonce = crypto.randomUUID();
    const digest = await otpHash(code, nonce, await this.codeSecret());
    await this.storage.put("quota", { attempts: [...quota.attempts, now], last: now });
    await this.storage.put("otp", { nonce, digest, session: (await this.storage.get("session")).digest, expires: now + 600000, remaining: 5 });
    await this.scheduleCleanup();
    try {
      if (this.env.GMAIL_APP_PASSWORD) {
        await sendGmailCode(ownerEmail, this.env.GMAIL_APP_PASSWORD, code);
      } else {
        await this.env.EMAIL.send({
        from: this.env.RESET_FROM,
        to: ownerEmail,
        subject: "Portfolio password reset",
        text: "Your portfolio reset code is " + code + ". It expires in 10 minutes. If you did not request a reset, ignore this email."
        });
      }
      return { status: 200, sent: true };
    } catch (error) {
      await this.storage.delete("otp");
      const failures = {
        "gmail-secret-format": "The Gmail App Password must contain 16 characters. Check GMAIL_APP_PASSWORD in Cloudflare.",
        "gmail-auth": "Google rejected the Gmail App Password. Create a new App Password for the portfolio Gmail and update GMAIL_APP_PASSWORD.",
        "gmail-temporary": "Gmail is temporarily refusing delivery. Try again later.",
        "gmail-delivery": "Gmail rejected the message. Check the sender account.",
        "gmail-timeout": "The connection to Gmail timed out. Please try again."
      };
      return { status: 503, error: failures[error.message] || "Could not connect to Gmail. Try again later." };
    }
  }

  async reset(code, password) {
    if (typeof password !== "string" || password.length < 12 || password.length > 128 || password.trim() !== password) {
      return { status: 400, error: "Use 12 to 128 characters without leading or trailing spaces." };
    }
    const invalid = { status: 400, error: "The code is invalid or expired." };
    const otp = await this.storage.get("otp");
    if (!otp || otp.session !== (await this.storage.get("session"))?.digest || otp.expires <= Date.now() || typeof code !== "string" || !/^\d{6}$/.test(code)) return invalid;
    if (!equal(await otpHash(code, otp.nonce, await this.codeSecret()), otp.digest)) {
      if (--otp.remaining === 0) await this.storage.delete("otp");
      else await this.storage.put("otp", otp);
      return invalid;
    }
    if (await this.verify(password)) return { status: 400, error: "Choose a different password." };
    const salt = crypto.randomUUID();
    const digest = await passwordHash(password, salt);
    await this.storage.transaction(async txn => {
      await txn.put("password", { salt, digest });
      await txn.delete("otp");
      await txn.delete("session");
    });
    return { status: 200, changed: true };
  }

  async alarm() {
    for (const key of ["otp", "session"]) {
      const entry = await this.storage.get(key);
      if (entry && entry.expires <= Date.now()) await this.storage.delete(key);
    }
    await this.scheduleCleanup();
  }

  async fetch(request) {
    const { action, password, code, token, currentPassword, email, phone } = await request.json();
    return this.ctx.blockConcurrencyWhile(async () => {
      if (action === "login") return Response.json(await this.login(password));
      if (action === "session" || action === "logout") {
        const authorized = await this.checkSession(password);
        if (authorized && action === "logout") {
          await this.storage.delete(["session", "otp"]);
        }
        return Response.json({ authorized });
      }
      if (action !== "send" && action !== "reset") return Response.json({ error: "Unknown action." }, { status: 400 });
      if (!await this.checkSession(token)) {
        return Response.json({ status: 401, error: "Unlock Owner access again." }, { status: 401 });
      }
      if (typeof currentPassword !== "string" || !await this.verify(currentPassword)) {
        return Response.json({ status: 403, error: "Current password is incorrect." }, { status: 403 });
      }
      if (typeof email !== "string" || email.trim().toLowerCase() !== ownerEmail ||
          typeof phone !== "string" || phone.trim() !== ownerPhone) {
        return Response.json({ status: 403, error: "Declined. The email and phone number must match the owner’s details." }, { status: 403 });
      }
      if (!this.env.GMAIL_APP_PASSWORD && !(this.env.EMAIL && this.env.RESET_FROM)) {
        return Response.json({ status: 503, error: "Email verification is not configured yet." }, { status: 503 });
      }
      const result = action === "send" ? await this.sendCode() : await this.reset(code, password);
      return Response.json(result, { status: result.status });
    });
  }
}
