import { connect } from "cloudflare:sockets";

// This transport is limited to the owner's own mailbox.
export async function sendGmailCode(email, appPassword, code) {
  const password = appPassword.replace(/\s/g, "");
  if (!/^[a-zA-Z0-9]{16}$/.test(password)) {
    throw new Error("gmail-secret-format");
  }
  const socket = connect({ hostname: "smtp.gmail.com", port: 465 }, { secureTransport: "on" });
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let pending = "";
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    socket.close().catch(() => {});
  }, 12000);

  async function expect(status) {
    while (true) {
      const lineEnd = pending.indexOf("\r\n");
      if (lineEnd < 0) {
        const { value, done } = await reader.read();
        if (done || pending.length > 16384) throw new Error("SMTP connection closed.");
        pending += decoder.decode(value, { stream: true });
        continue;
      }
      const line = pending.slice(0, lineEnd);
      pending = pending.slice(lineEnd + 2);
      if (!line.startsWith(String(status))) {
        if (status === 235 && /^(534|535) /.test(line)) throw new Error("gmail-auth");
        if (/^4\d\d /.test(line)) throw new Error("gmail-temporary");
        throw new Error("gmail-delivery");
      }
      if (line[3] === " ") return;
      if (line[3] !== "-") throw new Error("Invalid SMTP response.");
    }
  }

  async function send(command, status) {
    await writer.write(encoder.encode(command + "\r\n"));
    await expect(status);
  }

  try {
    await socket.opened;
    await expect(220);
    await send("EHLO portfolio", 250);
    const login = btoa("\0" + email + "\0" + password);
    await send("AUTH PLAIN " + login, 235);
    await send("MAIL FROM:<" + email + ">", 250);
    await send("RCPT TO:<" + email + ">", 250);
    await send("DATA", 354);
    const message = [
      "From: " + email,
      "To: " + email,
      "Subject: Portfolio password change code",
      "Date: " + new Date().toUTCString(),
      "Message-ID: <" + crypto.randomUUID() + "@gmail.com>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Your portfolio verification code is " + code + ".",
      "It expires in 10 minutes. Ignore this email if you did not request a password change.",
      "."
    ];
    await send(message.join("\r\n"), 250);
  } catch (error) {
    if (timedOut) throw new Error("gmail-timeout");
    throw error;
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
    writer.releaseLock();
    await socket.close().catch(() => {});
  }
}
