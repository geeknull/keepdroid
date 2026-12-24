# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Threat model and built-in safeguards

KeepDroid runs local host commands (`adb`) and reads files from connected Android devices. Key security boundaries in the codebase include:

- **Read-only backup workflow**: Backup and verification commands never write to or delete files on the Android device. Write operations exist only in the isolated companion file manager.
- **No silent host deletion**: Mirror mode quarantines extra host files into `_keepdroid_removed/<run-id>/` by default and never prunes local subtrees whose remote scan failed or returned `Permission denied`.
- **Archive extraction safety**: Automatic and manual `platform-tools` archive imports enforce Zip Slip path validation and verify `adb version` after extraction.
- **Shell escaping**: All remote Android paths passed through `adb shell` use strict POSIX single-quote escaping and reject NUL bytes.

## Reporting a vulnerability

Do not open a public GitHub issue for security vulnerabilities.

Instead, report the issue through GitHub Security Advisories for this repository, or contact the maintainers privately with:

1. A description of the vulnerability and its impact.
2. Minimal steps to reproduce it.
3. Any suggested fix or mitigation.

We aim to acknowledge reports within 72 hours and publish a fix and advisory promptly once confirmed.
