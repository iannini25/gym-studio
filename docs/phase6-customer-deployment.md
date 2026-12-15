# Customer Deployment and Phase 6 Operations

> **SUPERSEDED (2026-12-14).** The product is no longer installed by customers. It is operated by the vendor as a multi-tenant SaaS (see [Pillar 8](../product%20requirement/08_saas_platform_multitenancy.md) and [roadmap Phase 6](../product%20requirement/07_iterative_implementation_roadmap.md)). This runbook is kept only as a historical reference for the self-hosted tooling that still exists in the repository. Do not extend it. It and the tooling it describes are removed in Phase 6 milestone 6.6, which also adds a vendor hosting and operations runbook.

This guide describes the self-hosted Docker Compose reference deployment currently provided by the repository. It is a working single-host baseline, not a certification that every Phase 6 exit criterion has passed. The database remains NeDB, data is stored on a Docker volume, and TLS is terminated by a customer-managed reverse proxy. Signed air-gapped image bundles are supported; cloud/IaC and Kubernetes deployment profiles are not included.

## Requirements

- Docker Engine/Desktop with Docker Compose v2.
- A Linux host or customer-managed Docker-compatible environment with outbound access to build/pull the Node 22 and Nginx base images.
- Minimum starting point for a single studio: 2 vCPU, 4 GB RAM, 20 GB persistent storage. These figures are planning guidance only; production sizing has not been benchmarked.
- A DNS name and customer-managed HTTPS reverse proxy for any non-local deployment.
- An Ed25519 public verification key and vendor-signed license file for licensed deployments. Never put the signing private key on a customer host.

The Compose UI binds to `127.0.0.1:8080`; it is not directly exposed to the network. Configure a TLS reverse proxy to forward to that port, preserve the incoming `Host` header, and set `X-Forwarded-Proto: https`. Do not expose the API port directly.

## Fresh installation

From the repository root:

```powershell
Set-Location deployment
node .\install.mjs
```

The installer checks Docker and Compose, asks for the initial admin email and public application origin, and optionally imports a vendor Ed25519 public key. It generates a unique 192-bit bootstrap password, writes `deployment/.env` once, and builds/starts the stack. Save the one-time password in a password manager. The installer does not overwrite an existing `.env`.

The first boot seeds the demo records into the persistent NeDB volume. Replace/remove demo records before production use. The API is reached by the browser through the UI's same-origin `/api` proxy.

For an unlicensed evaluation, leave the verification key empty. The app remains available for member access and safety-critical workflows, but admin mutations are restricted. For a licensed deployment, configure the vendor's public key before importing a signed license. `LICENSE_PUBLIC_KEY` accepts PEM with literal `\n` between lines; restart the API after changing it:

```powershell
docker compose restart api
```

Sign-in sessions use secure cookies in production. The external URL must use HTTPS.

## Offline license workflow

The vendor creates an Ed25519 key pair in a secure, offline-controlled environment:

```powershell
npm --prefix api run license:keygen -- C:\secure\gym-license-private.pem C:\secure\gym-license-public.pem
```

Keep the private key outside the repository, outside customer infrastructure, and in an access-controlled backup. Configure the public key at the customer deployment in `LICENSE_PUBLIC_KEY`.

Create a payload JSON using these fields:

```json
{
  "licenseId": "lic_customer_0001",
  "customerName": "Example Fitness LLC",
  "sku": "GROWTH",
  "issuedAt": "2026-01-01T00:00:00.000Z",
  "expiresAt": "2027-01-01T00:00:00.000Z",
  "gracePeriodDays": 7,
  "maxStudios": 3,
  "maxMembers": 5000,
  "features": ["member-directory", "class-booking", "facility-ops", "brand-customization", "network-roaming"],
  "customDomain": "app.example.com",
  "emailFrom": "members@example.com"
}
```

On the vendor-controlled system:

```powershell
npm --prefix api run license:sign -- C:\secure\payload.json C:\secure\gym-license-private.pem C:\secure\signed-license.json
```

The customer admin signs into the app, opens **Branding & localization**, and imports `signed-license.json`. Signature verification is local and uses the configured public key; no phone-home request is made. Invalid files are rejected without replacing the current license.

The service derives active, grace-period, and expired state from the signed dates. An expired or missing license blocks admin write operations except license renewal, sign-out, access verification, member check-in, and facility incident/maintenance operations. Member self-service, read access, and safety-critical access are not license-gated. On tampered/malformed persisted license data, admin writes fail closed with an explicit service error; access/check-in/facility handling remains available.

The API enforces SKU feature entitlements on class booking/waitlist creation, branding changes, and edits to partner-network, merchant-perk, and loyalty data. Member enrollment is rejected when the licensed member cap is reached; concurrent enrollment attempts reserve capacity before writing, the demo seed reset checks its target data against the cap, and existing members are grandfathered when a lower-cap license is imported. A new studio record is checked against the studio cap, although the current data model and API expose only one studio record and do not yet support managing multiple studios.

Feature enforcement is limited to those existing API surfaces: facility safety/maintenance workflows remain available, and there are no distinct API surfaces yet for `advanced-admin` or `support-portal`. Treat the SKU matrix as enforced only for the explicitly listed operations, not as a complete product-wide feature gate.

## Backup, restore, update, and rollback

All NeDB files are on the `gym_data` volume. The backup utility verifies SHA-256 hashes and requires the API container to be stopped to avoid copying a live datastore. Backups are written to `deployment/backups/`; protect this directory because database files include member personal and health data.

Configure `BACKUP_DESTINATION` in `deployment/.env` to an absolute, customer-controlled path mounted from a separate disk, network share, or customer-managed backup volume. Do not point it inside the deployment directory. Set `BACKUP_RETENTION_COUNT` to the number of off-host snapshots to keep (default `30`). The host running the scheduled task must have write access to this destination.

Create and verify an off-host backup manually:

```powershell
node .\backup.mjs
```

The helper stops the API, makes a hash-verified NeDB snapshot, restarts the API, copies the snapshot to the destination, verifies the copied snapshot, and prunes old off-host snapshots according to the retention count. If snapshot creation fails it still attempts to restart the API. It deliberately does not copy a live datastore. The short API interruption is expected.

Schedule the helper to run at least daily to meet the default RPO of 24 hours. For Windows, create a daily task under an account that can access Docker and the backup destination:

```powershell
$action = New-ScheduledTaskAction -Execute 'C:\Program Files\nodejs\node.exe' -Argument '"C:\gym-studio\deployment\backup.mjs"' -WorkingDirectory 'C:\gym-studio\deployment'
$trigger = New-ScheduledTaskTrigger -Daily -At 2:00AM
Register-ScheduledTask -TaskName 'GymStudioOffHostBackup' -Action $action -Trigger $trigger -RunLevel Highest
```

For Linux, add a cron entry using the installed Node.js path and deployment location:

```cron
0 2 * * * cd /opt/gym-studio/deployment && /usr/bin/node ./backup.mjs >> /var/log/gym-studio-backup.log 2>&1
```

Monitor scheduler exit status and backup destination capacity. A mounted path is only off-host protection if it resides on separate, customer-controlled storage and is included in the customer's own storage protection policy.

Restore a snapshot by ID (copy the folder name under `deployment/backups/` or the configured off-host destination):

```powershell
docker compose stop api
try {
  docker compose run --rm --no-deps api node /app/api/scripts/data-maintenance.mjs restore snapshot-2026-10-12T23-00-00-000Z-a1b2c3d4
} finally {
  docker compose start api
}
```

Restore verifies the manifest and hashes, and first makes a pre-restore snapshot. Run restore only while the API is stopped. Test recovery on a separate deployment before relying on a backup for disaster recovery.

For a source-based patch update, preserve a known-good source revision and use the update helper:

```powershell
node .\update.mjs update 1.0.1
```

It takes a stopped-service backup before rebuilding, tags the local images by semantic version, and checks the UI/API health endpoint. On failure it attempts to restore the prior image version and backup. To explicitly roll back:

```powershell
node .\update.mjs rollback 1.0.0 snapshot-2026-10-12T23-00-00-000Z-a1b2c3d4
```

These update tools currently rebuild from a checked-out source tree; signed image bundles described below do not yet replace the source-based update workflow. There is no signed vendor release registry, database migration framework, or approved LTS policy.

## Air-gapped image distribution

The vendor creates a release bundle on a connected build host after producing the version-tagged API and UI images. Use a dedicated Ed25519 release-signing key, separate from the license key, kept offline:

```powershell
node .\deployment\images.mjs export C:\release\gym-studio-1.0.1 --signing-key C:\secure\release-private.pem --version 1.0.1
```

The signed manifest covers both image archive and deployment files. Transfer the bundle directory and the vendor release public key to the customer through the approved offline media process. On the customer host, verify the signature and checksums before loading any image:

```powershell
node .\images.mjs import . --public-key C:\secure\release-public.pem
node .\install.mjs --airgap
```

The air-gapped installer does not build or pull images. This path is for a fresh deployment; it does not overwrite an existing `deployment/.env` or replace the source-based update/rollback helper. It still prompts for the initial admin email and application origin and allows the customer to configure the license-verification public key. Import the separately vendor-signed license through the admin interface after startup. Do not transfer or place either signing private key on the customer host.

The bundle signature establishes integrity and authenticity only when the verification key was obtained through a trusted channel. This is a local offline release workflow, not a hosted release registry, provenance/attestation system, or LTS support policy.

## Export and support diagnostics

An authenticated admin can use **Branding & localization** to download:

- **Export customer data** — versioned JSON containing studio/member/class/enrollment/facility data and account metadata. Password hashes, sessions, access-pass tokens, and license signing material are excluded. The export contains sensitive member data and must be stored/transferred securely.
- **Download support diagnostics** — application/runtime versions, aggregate datastore record counts, license status, and configuration-presence flags. Secret values and database contents are not included.

Runtime logs are written to the customer-managed container runtime. To review the API log stream locally:

```powershell
docker compose logs --no-color --tail 200 api
```

The diagnostics download does not currently package logs. Raw container logs are not safe to attach by default because existing application error paths are not consistently structured or redacted. Review and redact logs manually before sending them to support; a sanitized support bundle remains open until logs can be safely allow-listed.

## Current Phase 6 coverage

| Requirement | Current state |
|---|---|
| Docker Compose API/UI bundle and persistent NeDB volume | Implemented; single-host reference only |
| Guided first-run setup and initial admin bootstrap | Implemented as a local CLI prompt; no browser setup wizard |
| Offline-signed Ed25519 license import and expiry behavior | Implemented; requires vendor key provisioning; feature gates cover current class, branding, and network-data write surfaces |
| SKU feature limits | Enforced for class booking/waitlist creation, branding writes, and network-data edits; not a UI-wide gate; safety/maintenance and unimplemented feature surfaces remain available |
| Member capacity limit | Enforced for new enrollment, including concurrent requests, and demo seed reset; existing members are grandfathered after a lower-cap license import |
| Studio capacity limit | Checked before inserting a studio record; multi-studio provisioning is not supported by the current single-studio API/data model |
| Admin restriction while preserving member access/check-in | Implemented at authenticated admin write boundary, with safety/license-renewal exceptions |
| White-label name/logo/color/currency, theme, and font | Existing admin configuration |
| Custom domain / customer mail and SMS delivery | Metadata only; DNS, outbound delivery, and provider integration remain unimplemented |
| Manual backup/restore and update/rollback helpers | Implemented with integrity checks; update still rebuilds a checked-out source tree |
| Scheduled off-host backup | Implemented by `backup.mjs`; host scheduler, separate customer storage, monitoring, and restore drills are operator responsibilities |
| Customer data export and sanitized diagnostics | Implemented; diagnostics do not bundle logs |
| Air-gapped image distribution | Signed Ed25519 release bundle and no-build installer mode implemented; not yet exercised on an offline host |
| Helm, Terraform, tested hardware sizing | Not implemented; current NeDB data model is a single-host baseline and is not ready for multi-replica Kubernetes or managed PostgreSQL templates |
| Release registry/provenance, approved LTS, formal support SLAs | Not implemented |
| DNS/custom domain and email/SMS delivery | Customer-managed DNS/reverse-proxy configuration required; outbound mail/SMS provider integration is not implemented |
| Clean-room customer install, expiry drill, independent rollback drill, sales sign-off | Not performed; required before declaring Phase 6 complete |

The reference deployment must not be presented as passing the Phase 6 clean-room, independent rollback, trial-sales, or production security exit criteria until those drills have been run and recorded.

## Remaining deployment decisions and validation

- **Kubernetes and Terraform:** Not supplied. The current persistent NeDB design is a single-host baseline; producing multi-replica or managed-database templates before a supported database architecture exists would imply guarantees this application does not provide.
- **Sizing:** The single-studio starting figures above are unbenchmarked planning guidance. Franchise and enterprise capacity claims require representative load and recovery testing.
- **LTS and support SLAs:** No commercial support durations, response-time commitments, escalation coverage, or exclusions have been approved. These must be set by the product/vendor owner before publishing a binding policy.
- **Domain and messaging:** The customer configures DNS and TLS at its reverse proxy. Transactional email/SMS delivery needs a selected provider, customer credentials, and consent/retention policy; no provider integration is included.
- **External Phase 6 gates:** Clean-room installation, independent rollback, trial-sales sign-off, and production DR exercises require customer or operations participants and infrastructure. Code changes alone cannot certify these outcomes.
