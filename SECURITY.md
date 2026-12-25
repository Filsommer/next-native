# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through GitHub's
private vulnerability reporting ("Report a vulnerability" on the Security tab).

Include what you can: the affected package and version (`@next-native/core`, `@next-native/push`), the platform (iOS,
Android, the CLI, the dev server), steps to reproduce or a proof of concept, and the impact you see.

We aim to acknowledge a report within 3 working days and to agree on a fix and disclosure timeline with you. We credit
reporters in the advisory unless you prefer otherwise.

## Supported versions

next-native is pre-1.0: fixes land on the latest release only.

## Scope

In scope: the framework packages in this repository (the CLI, the compiler, the iOS and Android runtimes, the dev
server and companion, over-the-air updates and their signing, `@next-native/push`'s client and sender). Out of
scope: vulnerabilities in Next.js, React or other dependencies themselves (report those upstream), and apps built
with next-native.
