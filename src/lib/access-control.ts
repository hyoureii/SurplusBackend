import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/admin/access";

export const accessControl = createAccessControl({
    user: [...defaultStatements.user, "read:me", "update:me"],
    session: [...defaultStatements.session, "revoke:me"],
    discountlisting: ["browse", "create", "update", "close", "convert"],
    donationlisting: ["browse", "create", "update", "close", "allocate", "claim"],
    listingtemplate: ["list:me", "create", "update", "delete:me"],
    reservation: [
        "read:me",
        "read:partner",
        "create:discount",
        "create:donation",
        "cancel",
        "validate",
        "unlock",
    ],
    pin: ["validate"],
    receipt: ["read:me", "read:partner"],
    review: ["browse", "create", "read:me", "read:partner"],
    location: ["read:me", "update:me", "list:partner", "list:recipient"],
    distribution: [
        "create",
        "list:me",
        "list:incoming",
        "list:own",
        "accept",
        "pickup",
        "deliver",
        "cancel",
    ],
    kyc: ["submit", "read:me", "list", "approve", "reject"],
    kycdocument: ["upload", "read:me", "read"],
    donationquota: ["read:me", "consume", "refund"],
    favorite: ["list:me", "create", "delete:me"],
    notification: ["register", "unregister", "read:me", "update:me", "update:loc"],
    csrreport: ["export", "read:me"],
    leaderboard: ["browse"],
    audit: ["read"],
});

export const roles = {
    user: accessControl.newRole({
        user: ["read:me", "update:me"],
        session: ["revoke:me"],
        discountlisting: ["browse"],
        donationlisting: ["browse"],
        reservation: ["read:me", "create:discount", "cancel"],
        receipt: ["read:me"],
        review: ["browse", "create", "read:me"],
        location: ["list:partner", "list:recipient"],
        kyc: ["submit", "read:me"],
        kycdocument: ["upload", "read:me"],
        favorite: ["list:me", "create", "delete:me"],
        notification: ["register", "unregister", "read:me", "update:me", "update:loc"],
        leaderboard: ["browse"],
    }),
    donorPartner: accessControl.newRole({
        user: ["read:me", "update:me"],
        session: ["revoke:me"],
        discountlisting: ["browse", "create", "update", "close", "convert"],
        donationlisting: ["browse", "create", "update", "close", "allocate"],
        listingtemplate: ["list:me", "create", "update", "delete:me"],
        reservation: ["read:me", "read:partner", "create:discount", "cancel", "validate"],
        pin: ["validate"],
        receipt: ["read:me", "read:partner"],
        review: ["browse", "create", "read:me", "read:partner"],
        location: ["read:me", "update:me", "list:partner", "list:recipient"],
        distribution: ["create", "list:own", "cancel"],
        kyc: ["submit", "read:me"],
        kycdocument: ["upload", "read:me"],
        favorite: ["list:me", "create", "delete:me"],
        notification: ["register", "unregister", "read:me", "update:me", "update:loc"],
        csrreport: ["export", "read:me"],
        leaderboard: ["browse"],
    }),
    verifiedRecipient: accessControl.newRole({
        user: ["read:me", "update:me"],
        session: ["revoke:me"],
        discountlisting: ["browse"],
        donationlisting: ["browse", "claim"],
        reservation: ["read:me", "create:discount", "create:donation", "cancel"],
        receipt: ["read:me"],
        review: ["browse", "create", "read:me"],
        location: ["read:me", "update:me", "list:partner", "list:recipient"],
        distribution: ["list:incoming"],
        kyc: ["submit", "read:me"],
        kycdocument: ["upload", "read:me"],
        donationquota: ["read:me", "consume", "refund"],
        favorite: ["list:me", "create", "delete:me"],
        notification: ["register", "unregister", "read:me", "update:me", "update:loc"],
        leaderboard: ["browse"],
    }),
    volunteer: accessControl.newRole({
        user: ["read:me", "update:me"],
        session: ["revoke:me"],
        discountlisting: ["browse"],
        donationlisting: ["browse"],
        reservation: ["read:me", "create:discount", "cancel"],
        receipt: ["read:me"],
        review: ["browse", "create", "read:me"],
        location: ["list:partner", "list:recipient"],
        distribution: ["list:me", "accept", "pickup", "deliver"],
        kyc: ["submit", "read:me"],
        kycdocument: ["upload", "read:me"],
        favorite: ["list:me", "create", "delete:me"],
        notification: ["register", "unregister", "read:me", "update:me", "update:loc"],
        leaderboard: ["browse"],
    }),
    admin: accessControl.newRole(accessControl.statements),
};

export type RoleName = keyof typeof roles;

type Statements = typeof accessControl.statements;

export type Permissions = { [K in keyof Statements]?: Statements[K][number][] };

export function parseRole(role: string | null | undefined): RoleName | null {
    if (role === null || role === undefined) {
        return "user";
    }
    return Object.hasOwn(roles, role) ? (role as RoleName) : null;
}
