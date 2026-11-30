import { parseArgs } from "node:util";
import { parseRole, roles } from "@/lib/access-control";

const { values } = parseArgs({
    options: { role: { type: "string", default: "user" } },
});

const role = parseRole(values.role);
if (role === null) {
    console.error(
        `Unknown role "${values.role}", expected one of: ${Object.keys(roles).join(", ")}`,
    );
    process.exit(1);
}

const now = Date.now();
const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
const userId = crypto.randomUUID();
const sessionId = crypto.randomUUID();
const token = crypto.randomUUID();
const name = `${role}-${userId.slice(0, 6)}`;
const email = `${userId}@example.com`;

const sql = [
    `INSERT INTO user (id, name, email, email_verified, role, banned, created_at, updated_at) VALUES ('${userId}', '${name}', '${email}', 1, '${role}', 0, ${now}, ${now});`,
    `INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at) VALUES ('${sessionId}', '${token}', '${userId}', ${expiresAt}, ${now}, ${now});`,
].join(" ");

const result = Bun.spawnSync(
    ["bunx", "wrangler", "d1", "execute", "surplus-db", "--local", "--command", sql],
    { stdout: "ignore", stderr: "inherit" },
);
if (result.exitCode !== 0) {
    process.exit(result.exitCode);
}

console.log(
    JSON.stringify(
        { userId, email, role, token, expiresAt: new Date(expiresAt).toISOString() },
        null,
        4,
    ),
);
