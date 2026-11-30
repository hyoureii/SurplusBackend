import { describe, expect, it } from "vitest";
import { accessControl, parseRole, roles } from "./access-control";

describe("user role", () => {
    it("can browse both listings", () => {
        expect(roles.user.authorize({ discountlisting: ["browse"] }).success).toBe(true);
        expect(roles.user.authorize({ donationlisting: ["browse"] }).success).toBe(true);
    });

    it("cannot claim a donation listing", () => {
        expect(roles.user.authorize({ donationlisting: ["claim"] }).success).toBe(false);
    });

    it("can order a discount listing and manage favorites", () => {
        expect(roles.user.authorize({ reservation: ["create:discount"] }).success).toBe(true);
        expect(roles.user.authorize({ favorite: ["create"] }).success).toBe(true);
    });
});

describe("donorPartner role", () => {
    it("can convert a discount listing and allocate a donation listing", () => {
        expect(roles.donorPartner.authorize({ discountlisting: ["convert"] }).success).toBe(true);
        expect(roles.donorPartner.authorize({ donationlisting: ["allocate"] }).success).toBe(true);
    });

    it("cannot claim a donation listing", () => {
        expect(roles.donorPartner.authorize({ donationlisting: ["claim"] }).success).toBe(false);
    });

    it("retains consumer grants", () => {
        expect(roles.donorPartner.authorize({ reservation: ["create:discount"] }).success).toBe(
            true,
        );
        expect(roles.donorPartner.authorize({ favorite: ["create"] }).success).toBe(true);
    });

    it("can manage own distributions and read own location", () => {
        expect(roles.donorPartner.authorize({ distribution: ["create", "cancel"] }).success).toBe(
            true,
        );
        expect(roles.donorPartner.authorize({ location: ["read:me", "update:me"] }).success).toBe(
            true,
        );
    });
});

describe("verifiedRecipient role", () => {
    it("can claim a donation listing", () => {
        expect(roles.verifiedRecipient.authorize({ donationlisting: ["claim"] }).success).toBe(
            true,
        );
    });

    it("cannot convert a discount listing", () => {
        expect(roles.verifiedRecipient.authorize({ discountlisting: ["convert"] }).success).toBe(
            false,
        );
    });

    it("can order a donation and consume quota", () => {
        expect(
            roles.verifiedRecipient.authorize({ reservation: ["create:donation"] }).success,
        ).toBe(true);
        expect(
            roles.verifiedRecipient.authorize({ donationquota: ["consume", "refund"] }).success,
        ).toBe(true);
    });

    it("can view incoming distributions", () => {
        expect(roles.verifiedRecipient.authorize({ distribution: ["list:incoming"] }).success).toBe(
            true,
        );
    });
});

describe("volunteer role", () => {
    it("can list, accept and deliver distributions", () => {
        expect(
            roles.volunteer.authorize({
                distribution: ["list:me", "accept", "pickup", "deliver"],
            }).success,
        ).toBe(true);
    });

    it("cannot create listings", () => {
        expect(roles.volunteer.authorize({ discountlisting: ["create"] }).success).toBe(false);
        expect(roles.volunteer.authorize({ donationlisting: ["create"] }).success).toBe(false);
    });
});

describe("role separation", () => {
    it("denies audit read to every role except admin", () => {
        for (const role of Object.values(roles)) {
            if (role === roles.admin) continue;
            expect(role.authorize({ audit: ["read"] }).success).toBe(false);
        }
        expect(roles.admin.authorize({ audit: ["read"] }).success).toBe(true);
    });

    it("denies kyc approve to every role except admin", () => {
        for (const role of Object.values(roles)) {
            if (role === roles.admin) continue;
            expect(role.authorize({ kyc: ["approve"] }).success).toBe(false);
        }
        expect(roles.admin.authorize({ kyc: ["approve"] }).success).toBe(true);
    });

    it("denies reservation unlock to every role except admin", () => {
        for (const role of Object.values(roles)) {
            if (role === roles.admin) continue;
            expect(role.authorize({ reservation: ["unlock"] }).success).toBe(false);
        }
        expect(roles.admin.authorize({ reservation: ["unlock"] }).success).toBe(true);
    });
});

describe("admin role", () => {
    it("authorizes every action of every resource", () => {
        for (const [resource, actions] of Object.entries(accessControl.statements)) {
            for (const action of actions) {
                const result = roles.admin.authorize({ [resource]: [action] } as never);
                expect(result.success, `${resource}:${action}`).toBe(true);
            }
        }
    });
});

describe("access control shape", () => {
    it("has the five role keys", () => {
        expect(Object.keys(roles).sort()).toEqual([
            "admin",
            "donorPartner",
            "user",
            "verifiedRecipient",
            "volunteer",
        ]);
    });
});

describe("parseRole", () => {
    it("returns each role key as is", () => {
        for (const role of Object.keys(roles)) {
            expect(parseRole(role)).toBe(role);
        }
    });

    it("treats a missing role as user", () => {
        expect(parseRole(null)).toBe("user");
        expect(parseRole(undefined)).toBe("user");
    });

    it("rejects unknown, empty and comma separated roles", () => {
        for (const role of ["superuser", "", "user,admin", "admin,", "toString", "Admin"]) {
            expect(parseRole(role), role).toBeNull();
        }
    });
});
