import { AwsClient } from "aws4fetch";
import type { Env } from "@/lib/env";

export type StorageBucket = "storage" | "kyc";

export const PRESIGN_PUT_TTL_SECONDS = 900;

function bucketName(env: Env, bucket: StorageBucket): string {
    return bucket === "storage" ? env.STORAGE_BUCKET_NAME : env.KYC_STORAGE_BUCKET_NAME;
}

async function presign(
    env: Env,
    bucket: StorageBucket,
    key: string,
    method: "PUT" | "GET",
    ttlSeconds: number,
): Promise<string> {
    const client = new AwsClient({
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        service: "s3",
        region: "auto",
    });
    const url = new URL(
        `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${bucketName(env, bucket)}/${key}`,
    );
    url.searchParams.set("X-Amz-Expires", String(ttlSeconds));
    const signed = await client.sign(url, { method, aws: { signQuery: true } });
    return signed.url;
}

export function presignPut(
    env: Env,
    bucket: StorageBucket,
    key: string,
    ttlSeconds: number = PRESIGN_PUT_TTL_SECONDS,
): Promise<string> {
    return presign(env, bucket, key, "PUT", ttlSeconds);
}

export function presignGet(
    env: Env,
    bucket: StorageBucket,
    key: string,
    ttlSeconds: number,
): Promise<string> {
    return presign(env, bucket, key, "GET", ttlSeconds);
}

export function publicUrl(env: Env, key: string): string | null {
    if (!env.STORAGE_PUBLIC_BASE_URL) {
        return null;
    }
    return `${env.STORAGE_PUBLIC_BASE_URL.replace(/\/+$/, "")}/${key}`;
}
