/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 solar.io
 *
 * libsodium-compatible crypto_box_seal / crypto_box_seal_open, assembled from
 * two vendored, public implementations (see README.md); no primitive is written
 * here. Output layout is libsodium's: ephemeral public key (32) || MAC (16) || ciphertext. */
#ifndef SEALEDBOX_SEALEDBOX_H
#define SEALEDBOX_SEALEDBOX_H

#include <stddef.h>

#define SEALEDBOX_SEAL_PUBLICKEYBYTES 32
#define SEALEDBOX_SEAL_SECRETKEYBYTES 32
#define SEALEDBOX_SEAL_OVERHEAD 48 /* 32 (ephemeral key) + 16 (MAC) */

/* out must hold mlen + SEALEDBOX_SEAL_OVERHEAD bytes. Fresh random ephemeral key. Returns 0 on success. */
int sealedbox_box_seal(unsigned char *out, const unsigned char *m, size_t mlen, const unsigned char pk[32]);

/* Same, with the ephemeral secret supplied. For known-answer tests ONLY: a reused ephemeral key breaks the scheme. */
int sealedbox_box_seal_with_secret(unsigned char *out, const unsigned char *m, size_t mlen,
                               const unsigned char pk[32], const unsigned char esk[32]);

/* out must hold clen - SEALEDBOX_SEAL_OVERHEAD bytes. Returns 0 on success, -1 if the box does not open. */
int sealedbox_box_seal_open(unsigned char *out, const unsigned char *c, size_t clen,
                        const unsigned char pk[32], const unsigned char sk[32]);

/* X25519 public key for a secret key (tests derive a recipient pair with it). */
int sealedbox_box_public_from_secret(unsigned char pk[32], const unsigned char sk[32]);

#endif
