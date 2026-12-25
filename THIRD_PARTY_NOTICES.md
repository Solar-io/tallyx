# Third-party notices

Tallyx is AGPL-3.0-only (see `LICENSE`). It includes the following work under its own licences.

| What | Where | Licence |
|---|---|---|
| devsync (sync library), Copyright solar.io | `src/vendor/devsync/`, `tallyx-ios/Vendor/devsync/` | Apache-2.0 (`LICENSE` in each folder) |
| Report package (send path), Copyright solar.io | `src/vendor/reporter/`, `tallyx-ios/TallyxCore/Sources/TallyxCore/Report/` | GPL-3.0-or-later |
| TweetNaCl 20140427 (public domain) and BLAKE2b reference code (CC0) | `tallyx-ios/TallyxCore/Sources/CSealedBox/` | as named; GPL-3.0-or-later glue |
| jsQR 1.4.0, by the jsQR authors | `src/vendor/devsync/jsqr.js` | Apache-2.0 (`src/vendor/devsync/LICENSE.jsqr`) |
| Hanken Grotesk | iPhone app fonts | SIL OFL 1.1 |
| JetBrains Mono | iPhone app fonts | SIL OFL 1.1 |
| Space Grotesk | iPhone app fonts | SIL OFL 1.1 |
| IBM Plex Sans and IBM Plex Mono | fetched at build time and included in the web and Mac apps | SIL OFL 1.1 |

Packages installed by npm keep their own licences; the lock files list them. The Rust crates and
Swift packages are listed below.

The full licence texts are in `public/third-party-licences.txt` (web and Mac apps) and
`tallyx-ios/TallyxApp/Resources/ThirdPartyLicences.txt` (iPhone app), shown in each app under
Settings, About. After changing a dependency, run `npm ci && node scripts/gen-licences.mjs`.

## iPhone app: Swift packages

Resolved by Swift Package Manager (`Package.resolved`). Both licences can be combined with AGPL-3.0.

| Package | Licence | Notice |
|---|---|---|
| [supabase-swift](https://github.com/supabase/supabase-swift) 2.39.0 | MIT | Copyright (c) 2021 Supabase |
| [swift-clocks](https://github.com/pointfreeco/swift-clocks) 1.0.6 | MIT | Copyright (c) 2022 Point-Free |
| [swift-concurrency-extras](https://github.com/pointfreeco/swift-concurrency-extras) 1.3.2 | MIT | Copyright (c) 2023 Point-Free |
| [xctest-dynamic-overlay](https://github.com/pointfreeco/xctest-dynamic-overlay) 1.8.1 | MIT | Copyright (c) 2021 Point-Free, Inc. |
| [swift-asn1](https://github.com/apple/swift-asn1) 1.5.1 | Apache-2.0 | Copyright 2022 The SwiftASN1 Project; includes derivations of scripts from SwiftNIO and Swift OpenAPI Generator |
| [swift-crypto](https://github.com/apple/swift-crypto) 4.5.2 | Apache-2.0 | Copyright 2019 The SwiftCrypto Project; includes Wycheproof test vectors and files derived from SwiftNIO |
| [swift-http-types](https://github.com/apple/swift-http-types) 1.5.1 | Apache-2.0 | Copyright 2023 The Swift HTTP Types Project; includes derivations of scripts from SwiftNIO |

## Mac app: Rust crates

The 230 crates built into the Mac app, or used to build it (`desktop/src-tauri/Cargo.lock`, macOS
targets, without test-only crates). Every licence here can be combined with AGPL-3.0; where a
crate offers a choice, the permissive one applies. The MPL-2.0 crates are used unmodified, carry no
"Incompatible With Secondary Licenses" notice, and their source is on crates.io.

**Apache-2.0 OR MIT** (137): anyhow 1.0.105, base64 0.21.7, base64 0.23.1, bit-set 0.11.1, bit-vec 0.10.2, bitflags 2.13.2, block-buffer 0.12.3, camino 1.2.6, cargo-platform 0.3.3, cargo_toml 1.0.1, cc 1.15.0, cfg-if 1.0.5, const-oid 0.10.3, cookie 0.18.4, core-foundation 0.10.1, core-foundation-sys 0.8.7, core-graphics 0.25.0, core-graphics-types 0.2.0, cpufeatures 0.3.2, crc32fast 1.5.6, crossbeam-channel 0.5.17, crossbeam-utils 0.8.23, crypto-common 0.2.2, ctor 1.0.15, deranged 0.5.9, digest 0.11.3, dirs 7.0.0, dirs-sys 0.5.0, displaydoc 0.2.7, dtoa 1.0.11, dyn-clone 1.0.20, embed_plist 1.2.2, equivalent 1.0.3, erased-serde 0.4.12, fastrand 2.5.0, fdeflate 0.3.7, find-msvc-tools 0.1.18, flate2 1.1.11, fnv 1.0.7, foreign-types 0.5.0, foreign-types-macros 0.2.4, foreign-types-shared 0.3.1, form_urlencoded 1.2.3, getrandom 0.3.4, getrandom 0.4.4, glob 0.3.4, hashbrown 0.17.2, heck 0.5.0, html5ever 0.40.1, http 1.6.0, hybrid-array 0.4.16, ident_case 1.0.1, idna 1.1.0, idna_adapter 1.2.2, indexmap 2.15.0, itoa 1.0.19, json-patch 5.0.0, jsonptr 0.8.2, keyboard-types 0.8.3, libc 0.2.192, lock_api 0.4.14, log 0.4.35, markup5ever 0.40.0, mime 0.3.18, muda 0.22.3, num-conv 0.2.2, parking_lot 0.12.5, parking_lot_core 0.9.12, percent-encoding 2.3.2, pin-project-lite 0.2.19, png 0.18.1, powerfmt 0.2.1, proc-macro2 1.0.107, quote 1.0.47, regex 1.13.2, regex-automata 0.4.19, regex-syntax 0.8.12, rustc-hash 2.1.5, rustc_version 0.4.1, scopeguard 1.2.0, semver 1.0.28, serde 1.0.230, serde-untagged 0.1.9, serde_core 1.0.230, serde_derive 1.0.230, serde_derive_internals 0.29.1, serde_json 1.0.157, serde_repr 0.1.21, serde_spanned 1.1.3, serde_with 3.25.0, serde_with_macros 3.25.0, serialize-to-javascript 0.1.2, serialize-to-javascript-impl 0.1.2, servo_arc 0.5.0, sha2 0.11.3, shlex 2.0.1, siphasher 1.0.5, smallvec 1.16.7, socket2 0.6.7, stable_deref_trait 1.2.1, string_cache 0.11.0, string_cache_codegen 0.11.2, swift-rs 1.0.9, syn 2.0.119, syn 3.0.10, tauri 2.13.1, tauri-build 2.8.1, tauri-codegen 2.8.1, tauri-macros 2.8.1, tauri-plugin-single-instance 2.5.5, tauri-runtime 2.13.1, tauri-runtime-wry 2.14.0, tauri-utils 2.11.1, tendril 0.5.1, thiserror 2.0.24, thiserror-impl 2.0.24, time 0.3.55, time-core 0.1.9, time-macros 0.2.32, toml 1.2.3+spec-1.1.0, toml_datetime 0.6.11, toml_datetime 1.1.3+spec-1.1.0, toml_edit 0.22.27, toml_parser 1.1.7+spec-1.1.0, toml_write 0.1.2, toml_writer 1.2.0+spec-1.1.0, typeid 1.0.3, typenum 1.20.1, url 2.5.9, utf8_iter 1.1.0, utf_types 1.0.0, uuid 1.30.0, version_check 0.9.5, web-time 1.1.0, web_atoms 0.3.0, window-vibrancy 0.8.1, wry 0.58.2

**MIT** (42): block2 0.6.2, bytes 1.12.2, cargo_metadata 0.23.1, cfb 0.14.0, darling 0.24.1, darling_core 0.24.1, darling_macro 0.24.1, derive_more 2.1.1, derive_more-impl 2.1.1, dom_query 0.30.1, embed-resource 3.0.12, ico 0.6.0, infer 0.22.0, mio 1.2.6, new_debug_unreachable 1.0.6, objc2 0.6.5, objc2-encode 4.1.0, objc2-foundation 0.3.2, open 5.4.5, phf 0.14.0, phf_codegen 0.14.0, phf_generator 0.14.0, phf_macros 0.14.0, phf_shared 0.14.0, plist 1.11.0, precomputed-hash 0.1.1, quick-xml 0.42.0, rfd 0.18.0, schemars 0.8.22, schemars_derive 0.8.22, simd-adler32 0.3.10, strsim 0.11.1, synstructure 0.14.0, tauri-winres 0.3.7, tokio 1.55.0, tracing 0.1.45, tracing-attributes 0.1.32, tracing-core 0.1.37, urlpattern 0.6.0, winnow 0.7.15, winnow 1.0.5, zmij 1.0.23

**Unicode-3.0** (18): icu_collections 2.4.0, icu_locale_core 2.4.0, icu_normalizer 2.4.0, icu_normalizer_data 2.4.0, icu_properties 2.4.0, icu_properties_data 2.4.0, icu_provider 2.4.0, litemap 0.8.3, potential_utf 0.1.6, tinystr 0.8.5, writeable 0.6.4, yoke 0.8.4, yoke-derive 0.8.4, zerofrom 0.1.8, zerofrom-derive 0.1.8, zerotrie 0.2.5, zerovec 0.11.9, zerovec-derive 0.11.7

**Apache-2.0 OR MIT OR Zlib** (13): dispatch2 0.3.1, miniz_oxide 0.8.9, miniz_oxide 0.9.1, objc2-app-kit 0.3.2, objc2-core-foundation 0.3.2, objc2-core-location 0.3.2, objc2-exception-helper 0.1.1, objc2-quartz-core 0.3.2, objc2-uniform-type-identifiers 0.3.2, objc2-user-notifications 0.3.2, objc2-web-kit 0.3.2, raw-window-handle 0.6.2, static_vcruntime 3.0.0

**MIT OR Unlicense** (5): aho-corasick 1.1.5, byteorder 1.5.1, memchr 2.8.4, same-file 1.0.6, walkdir 2.5.1

**MPL-2.0** (5): cssparser 0.38.0, cssparser-macros 0.7.1, dtoa-short 0.3.5, option-ext 0.2.0, selectors 0.41.0

**BSD-3-Clause** (2): alloc-no-stdlib 3.0.0, alloc-stdlib 0.3.0

**Zlib** (1): foldhash 0.2.0

**(MIT OR Apache-2.0) AND Unicode-3.0** (1): unicode-ident 1.0.27

**0BSD OR Apache-2.0 OR MIT** (1): adler2 2.0.1

**Apache-2.0** (1): tao 0.38.0

**Apache-2.0 AND MIT** (1): dpi 0.1.2

**Apache-2.0 OR CC0-1.0 OR MIT-0** (1): dunce 1.0.5

**BSD-3-Clause AND MIT** (1): brotli 9.1.6

**BSD-3-Clause OR MIT** (1): brotli-decompressor 6.4.2

## Font copyrights

- Copyright 2021 The Hanken Grotesk Project Authors (https://github.com/marcologous/hanken-grotesk)
- Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
- Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)
- Copyright 2017 IBM Corp. with Reserved Font Name "Plex" (https://github.com/IBM/plex)

## SIL Open Font License, Version 1.1

```
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
