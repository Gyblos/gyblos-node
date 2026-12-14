# Desktop signing

The desktop release packages are signed so that macOS and Windows show Gyblos as
a known publisher instead of an unidentified developer.
`.github/workflows/desktop-packages.yml` signs them when the secrets and
variables below exist; the workflow runs on a manual dispatch and on releases,
so a pull request or a fork cannot build or sign here. This page is the
maintainer setup. A Spanish copy is in
[desktop-signing.es.md](desktop-signing.es.md); keep both in step.

Everything here is a one-time setup by an account owner. Do not paste a
certificate, password or key into an issue, chat or commit: add it only as a
secret of the `desktop-signing` environment.

## The `desktop-signing` environment

Every secret and variable on this page goes in a GitHub environment, never in
repository secrets: anyone who can push a branch could read repository secrets
from a workflow they edit. Only the signing jobs name the environment. A release
reaches the desktop workflow through `release-seller-image.yml`, which passes
each secret by name; GitHub gives a reusable workflow an empty value for any
environment secret its caller does not pass, so a new signing secret goes in
both workflows.

1. Open **Settings > Environments** and create `desktop-signing` (a release run
   may already have created it, empty).
2. Under **Deployment branches and tags**, choose **Selected branches and tags**
   and add the tag pattern `v*` and the branch `develop` (for the manual test
   run). A manual run from any other branch then packages unsigned and stops at
   the environment gate before signing.
3. Under **Required reviewers**, add the maintainers who approve each signed
   build, and keep **Prevent self-review** off only if a single maintainer must
   approve their own releases.
4. Only after saving those rules, add the secrets with **Add environment
   secret** and the variables with **Add environment variable** in that
   environment.
5. Add a tag ruleset (**Settings > Rules > Rulesets**) so only maintainers can
   create `v*` tags. Before approving a `desktop-signing` deployment, check the
   run's ref and commit.

| Platform | What signs                                                               | Approximate cost                                                  |
| -------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| macOS    | Developer ID Application certificate, notarized by Apple                 | Apple Developer Program, USD 99 per year                          |
| Windows  | Azure Artifact Signing, or an OV code-signing certificate in a cloud HSM | USD 9.99 per month, or about USD 130 per year plus a cloud signer |
| Linux    | Nothing extra: the `.sha256` files and the release page                  | none                                                              |

Prices change; check them on the vendor's page before paying.

## macOS: Developer ID and notarization

1. Enroll in the
   [Apple Developer Program](https://developer.apple.com/programs/enroll/) as an
   organization, so the certificate names the company instead of a person.
   Organization enrollment needs the company's legal name, a
   [D-U-N-S number](https://developer.apple.com/help/account/membership/D-U-N-S/)
   (free, can take days) and a website on the company's domain. Approval can
   take one to two weeks.
2. As the Account Holder, create the certificate on a Mac: open **Keychain
   Access > Certificate Assistant > Request a Certificate From a Certificate
   Authority**, save the request to disk, then in
   [Certificates](https://developer.apple.com/account/resources/certificates/add)
   choose **Developer ID Application** (G2 Sub-CA), upload the request and
   download the `.cer`. Double-click it to add it to the login keychain.
3. In Keychain Access, find **Developer ID Application: <company> (<team
   ID>)**, expand it to check the private key is there, select both and
   **Export** as `developer-id.p12` with a strong password.
4. Create the notarization key: in
   [App Store Connect > Users and Access > Integrations](https://appstoreconnect.apple.com/access/integrations/api),
   request API access if asked, then add a **Team Key** with the **Developer**
   role (use **App Manager** if notarization answers 401). Note the **Issuer
   ID** and **Key ID**, and download `AuthKey_<key ID>.p8`. It downloads only
   once.
5. Add these secrets to the `desktop-signing` environment:

| Secret                       | Value                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `MACOS_CERTIFICATE`          | Run `base64 -i developer-id.p12 \| pbcopy`, then paste                         |
| `MACOS_CERTIFICATE_PASSWORD` | The `.p12` export password                                                     |
| `APPLE_API_KEY`              | The whole text of `AuthKey_<key ID>.p8`, including the `BEGIN` and `END` lines |
| `APPLE_API_KEY_ID`           | The Key ID                                                                     |
| `APPLE_API_ISSUER_ID`        | The Issuer ID                                                                  |

Clear the clipboard, then delete the local `.p12` and `.p8` copies, or keep them
only in a password manager. The certificate lasts five years.

What the workflow does with them: it imports the certificate into a temporary
keychain, and `apps/desktop/scripts/sign.ts` signs every binary in `Gyblos.app`
with the hardened runtime and `apps/desktop/resources/entitlements.mac.plist`
(only `com.apple.security.cs.allow-jit`), sends the app to `notarytool`, waits
for Apple and staples the ticket. The job then checks the app with `codesign`,
`spctl` and `stapler`. It then puts the app in a `.dmg`, signs the image with
the same identity, notarizes and staples it, checks it the same way and deletes
the keychain. Each notarization usually takes minutes but can take longer; the
job allows an hour for both.

## Windows: Authenticode

The workflow signs `gyblos-desktop.exe` with
[jsign](https://ebourg.github.io/jsign/) on Linux, so any signer jsign supports
works. Since 2023, code-signing keys must live in hardware or a cloud HSM, so a
`.pfx` file in a secret is not an option. Pick one path.

### Option A: Azure Artifact Signing (preferred when eligible)

Artifact Signing (formerly Trusted Signing) costs USD 9.99 per month (Basic,
5,000 signatures) and needs no certificate purchase. Microsoft issues public
certificates only to organizations in its supported countries (the United
States, Canada, the European Union and the United Kingdom, among others) and to
individuals in the United States and Canada. Check the current list in the
[quickstart](https://learn.microsoft.com/azure/artifact-signing/quickstart). A
company registered only in an unsupported country, such as Chile, cannot use it
and should take option B.

1. Create a paid Azure subscription (free and trial subscriptions do not work)
   and register the `Microsoft.CodeSigning` resource provider.
2. Create an Artifact Signing account in a region and note its endpoint host,
   for example `eus.codesigning.azure.net` for East US.
3. Under **Identity validation**, request a **Public** validation for the
   organization (your user needs the **Artifact Signing Identity Verifier**
   role). Microsoft checks the company; it can take several business days.
4. Create a **Public Trust** certificate profile from that validation.
5. In **Microsoft Entra ID > App registrations**, register an app (for example
   `gyblos-desktop-signing`), add a client secret, and on the certificate
   profile assign that app the **Artifact Signing Certificate Profile Signer**
   role (formerly Trusted Signing Certificate Profile Signer).
6. Add these variables and secrets to the `desktop-signing` environment:

| Kind     | Name                        | Value                                               |
| -------- | --------------------------- | --------------------------------------------------- |
| Variable | `WINDOWS_SIGNING_STORETYPE` | `TRUSTEDSIGNING`                                    |
| Variable | `WINDOWS_SIGNING_KEYSTORE`  | The endpoint host, e.g. `eus.codesigning.azure.net` |
| Variable | `WINDOWS_SIGNING_ALIAS`     | `<account name>/<certificate profile name>`         |
| Secret   | `AZURE_TENANT_ID`           | The Entra tenant ID                                 |
| Secret   | `AZURE_CLIENT_ID`           | The app registration's client ID                    |
| Secret   | `AZURE_CLIENT_SECRET`       | The client secret value                             |

The client secret expires (at most two years); renew it before then.

### Option B: OV certificate with cloud signing

For a company outside Artifact Signing's countries, buy an organization
validation (OV) code-signing certificate whose key stays in the vendor's cloud
HSM and which jsign can drive. [SSL.com eSigner](https://www.ssl.com/esigner/)
works well in CI: the OV certificate is about USD 130 per year and eSigner cloud
signing is a monthly plan on top (check the current tiers). The vendor validates
the company before issuing it.

After enrolling the certificate in eSigner, note the account username and
password, the certificate's **credential ID**, and the **TOTP secret** shown
when you set up automated signing. Add to the `desktop-signing` environment:

| Kind     | Name                        | Value                    |
| -------- | --------------------------- | ------------------------ |
| Variable | `WINDOWS_SIGNING_STORETYPE` | `ESIGNER`                |
| Variable | `WINDOWS_SIGNING_KEYSTORE`  | `https://cs.ssl.com`     |
| Variable | `WINDOWS_SIGNING_ALIAS`     | The credential ID        |
| Secret   | `WINDOWS_SIGNING_STOREPASS` | `<username>\|<password>` |
| Secret   | `WINDOWS_SIGNING_KEYPASS`   | The TOTP secret          |

When you switch from one option to another, delete the previous option's
secrets: a leftover `WINDOWS_SIGNING_STOREPASS` makes jsign ignore the `AZURE_*`
credentials. Setting any Windows variable or secret turns signing on, so a
partial setup fails the job.

A key in Azure Key Vault also works: set `WINDOWS_SIGNING_STORETYPE` to
`AZUREKEYVAULT`, the keystore to the vault name and the alias to the certificate
name, and use the three `AZURE_*` secrets of option A for an app that may sign
with it. The workflow does not provide the extra certificate files that other
jsign store types such as `GOOGLECLOUD` and `DIGICERTONE` need.

### SmartScreen

A signed executable shows the company as publisher instead of "Unknown
publisher". Microsoft SmartScreen can still warn about a new certificate until
enough people have downloaded signed releases; that reputation builds over time
and no certificate type skips it.

## After adding the secrets

1. Run **Actions > Desktop packages > Run workflow** on `develop` and approve
   the `desktop-signing` deployment once both packaging jobs finish. The macOS
   and Windows signing jobs wait for it together, so one approval normally
   covers both; approve again if one is still waiting. A manual run signs, so it
   uses a notarization and a few signatures. A pull request cannot trigger this
   workflow, so it never signs. Each release also waits for that approval before
   signing the desktop app.
2. Download the artifacts. On a Mac, unzip and run
   `spctl --assess --type execute -vv Gyblos.app`: it should print
   `source=Notarized Developer ID`, and so should
   `spctl --assess --type open --context context:primary-signature -vv gyblos-desktop-darwin-arm64.dmg`.
   On Windows, run `Get-AuthenticodeSignature .\gyblos-desktop.exe` in
   PowerShell: it should print `Valid` and the company. The workflow's Windows
   smoke already fails on an invalid signature.
3. Before the first signed release, check the wallet on a Mac: create a
   disposable wallet in the current unsigned app, install the signed build over
   it and unlock that wallet. The wallet key is kept in the Keychain for the
   app's code signature, which changes from ad hoc to the Developer ID, so macOS
   may ask once to allow access. Write down what it asks for the release notes.
4. The next release tag signs its packages the same way. Check its packages with
   the same commands: only a release run passes the secrets through
   `release-seller-image.yml`, so a manual run does not prove that path.

A partial setup fails the job instead of shipping an unsigned or half-signed
package: setting any macOS secret requires all five, and setting any Windows
variable or secret requires the three Windows variables.
