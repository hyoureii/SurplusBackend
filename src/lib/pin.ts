export async function hashPin(secret: string, pin: string): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(pin));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generatePin(): string {
    const [value] = crypto.getRandomValues(new Uint32Array(1));
    return String((value ?? 0) % 1_000_000).padStart(6, "0");
}
