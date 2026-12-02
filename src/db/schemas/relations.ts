import { defineRelations } from "drizzle-orm";
import { account } from "./account";
import { auditlog } from "./auditlog";
import { distribution } from "./distribution";
import { donationquota } from "./donationquota";
import { favorite } from "./favorite";
import { kyc } from "./kyc";
import { kycdocument } from "./kycdocument";
import { listing } from "./listing";
import { listingtemplate } from "./listingtemplate";
import { location } from "./location";
import { notificationdevice } from "./notificationdevice";
import { notificationpreference } from "./notificationpreference";
import { payment } from "./payment";
import { pin } from "./pin";
import { receipt } from "./receipt";
import { reservation } from "./reservation";
import { review } from "./review";
import { session } from "./session";
import { user } from "./user";
import { verification } from "./verification";

export const relations = defineRelations(
    {
        account,
        auditlog,
        distribution,
        donationquota,
        favorite,
        kyc,
        kycdocument,
        listing,
        listingtemplate,
        location,
        notificationdevice,
        notificationpreference,
        payment,
        pin,
        receipt,
        reservation,
        review,
        session,
        user,
        verification,
    },
    (r) => ({
        listing: {
            partner: r.one.user({ from: r.listing.partnerId, to: r.user.id }),
        },
        listingtemplate: {
            partner: r.one.user({ from: r.listingtemplate.partnerId, to: r.user.id }),
        },
        reservation: {
            listing: r.one.listing({ from: r.reservation.listingId, to: r.listing.id }),
            partner: r.one.user({ from: r.reservation.partnerId, to: r.user.id }),
            consumer: r.one.user({ from: r.reservation.consumerId, to: r.user.id }),
            location: r.one.location({ from: r.reservation.locationId, to: r.location.id }),
            payment: r.one.payment({ from: r.reservation.paymentId, to: r.payment.id }),
            pin: r.one.pin({ from: r.reservation.pinId, to: r.pin.id }),
            receipt: r.one.receipt({ from: r.reservation.receiptId, to: r.receipt.id }),
            review: r.one.review({ from: r.reservation.reviewId, to: r.review.id }),
        },
        payment: {
            reservation: r.one.reservation({ from: r.payment.reservationId, to: r.reservation.id }),
        },
        pin: {
            reservation: r.one.reservation({ from: r.pin.reservationId, to: r.reservation.id }),
        },
        receipt: {
            reservation: r.one.reservation({ from: r.receipt.reservationId, to: r.reservation.id }),
            partner: r.one.user({ from: r.receipt.partnerId, to: r.user.id }),
            consumer: r.one.user({ from: r.receipt.consumerId, to: r.user.id }),
        },
        location: {
            user: r.one.user({ from: r.location.userId, to: r.user.id }),
        },
        distribution: {
            listing: r.one.listing({ from: r.distribution.listingId, to: r.listing.id }),
            partner: r.one.user({ from: r.distribution.partnerId, to: r.user.id }),
            recipient: r.one.user({ from: r.distribution.recipientId, to: r.user.id }),
            volunteer: r.one.user({ from: r.distribution.volunteerId, to: r.user.id }),
            review: r.one.review({ from: r.distribution.reviewId, to: r.review.id }),
        },
        kyc: {
            user: r.one.user({ from: r.kyc.userId, to: r.user.id }),
            reviewer: r.one.user({ from: r.kyc.reviewedBy, to: r.user.id }),
        },
        kycdocument: {
            kyc: r.one.kyc({ from: r.kycdocument.kycId, to: r.kyc.id }),
        },
        donationquota: {
            user: r.one.user({ from: r.donationquota.userId, to: r.user.id }),
        },
        favorite: {
            user: r.one.user({ from: r.favorite.userId, to: r.user.id }),
            partner: r.one.user({ from: r.favorite.partnerId, to: r.user.id }),
        },
        notificationdevice: {
            user: r.one.user({ from: r.notificationdevice.userId, to: r.user.id }),
        },
        notificationpreference: {
            user: r.one.user({ from: r.notificationpreference.userId, to: r.user.id }),
        },
        auditlog: {
            actor: r.one.user({ from: r.auditlog.actorId, to: r.user.id }),
        },
        review: {
            reservation: r.one.reservation({
                from: r.review.reservationId,
                to: r.reservation.id,
            }),
            distribution: r.one.distribution({
                from: r.review.distributionId,
                to: r.distribution.id,
            }),
            listing: r.one.listing({ from: r.review.listingId, to: r.listing.id }),
            partner: r.one.user({ from: r.review.partnerId, to: r.user.id }),
            author: r.one.user({ from: r.review.authorId, to: r.user.id }),
        },
    }),
);
