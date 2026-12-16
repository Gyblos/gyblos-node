# Firma de la app de escritorio

Los paquetes de la app de escritorio se firman para que macOS muestre a Gyblos
como editor conocido, y no como "desarrollador no identificado". La app de
escritorio de Windows no se distribuye, así que esta página cubre solo macOS.
`.github/workflows/desktop-packages.yml` los firma cuando existen los secretos
de abajo; el workflow corre en un dispatch manual y en los releases, así que un
pull request o un fork no compilan ni firman aquí. Esta página es la
configuración para mantenedores; la versión en inglés es
[desktop-signing.md](desktop-signing.md) y ambas se actualizan juntas.

Todo esto lo hace una sola vez quien es dueño de las cuentas. No pegues un
certificado, contraseña o clave en un issue, chat o commit: agrégalo solo como
secreto del environment `desktop-signing`.

## El environment `desktop-signing`

Todos los secretos de esta página van en un environment de GitHub, nunca en los
secretos del repositorio: cualquiera que pueda subir una rama podría leer los
secretos del repositorio desde un workflow que edite. Solo los jobs que firman
nombran el environment. Un release llega al workflow de escritorio a través de
`release-seller-image.yml`, que pasa cada secreto por nombre; GitHub entrega un
valor vacío a un workflow reutilizable por cada secreto del environment que su
llamador no pase, así que un secreto de firma nuevo va en ambos workflows.

1. Abre **Settings > Environments** y crea `desktop-signing` (puede que una
   ejecución de release ya lo haya creado, vacío).
2. En **Deployment branches and tags**, elige **Selected branches and tags** y
   agrega el patrón de tag `v*` y la rama `develop` (para la prueba manual). Una
   ejecución manual desde otra rama empaqueta sin firmar y se detiene en el
   environment antes de firmar.
3. En **Required reviewers**, agrega a los mantenedores que aprueban cada
   compilación firmada; deja **Prevent self-review** apagado solo si un único
   mantenedor debe aprobar sus propios releases.
4. Solo después de guardar esas reglas, agrega los secretos con **Add
   environment secret** dentro de ese environment.
5. Agrega un ruleset de tags (**Settings > Rules > Rulesets**) para que solo los
   mantenedores puedan crear tags `v*`. Antes de aprobar un deployment
   `desktop-signing`, revisa la ref y el commit de la ejecución.

| Plataforma | Qué firma                                                  | Costo aproximado                       |
| ---------- | ---------------------------------------------------------- | -------------------------------------- |
| macOS      | Certificado Developer ID Application, notarizado por Apple | Apple Developer Program, USD 99 al año |
| Linux      | Nada extra: los archivos `.sha256` y la página del release | nada                                   |

Los precios cambian; revísalos en la página del proveedor antes de pagar.

## macOS: Developer ID y notarización

1. Inscríbete en el
   [Apple Developer Program](https://developer.apple.com/programs/enroll/) como
   organización, para que el certificado muestre la empresa y no a una persona.
   Se necesita el nombre legal de la empresa, un
   [número D-U-N-S](https://developer.apple.com/help/account/membership/D-U-N-S/)
   (gratis, puede tardar días) y un sitio web en el dominio de la empresa. La
   aprobación puede tardar una o dos semanas.
2. Como Account Holder, crea el certificado en un Mac: abre **Acceso a
   Llaveros > Asistente de Certificados > Solicitar un certificado de una
   autoridad de certificación**, guarda la solicitud en disco, luego en
   [Certificates](https://developer.apple.com/account/resources/certificates/add)
   elige **Developer ID Application** (G2 Sub-CA), sube la solicitud y descarga
   el `.cer`. Haz doble clic para agregarlo al llavero de inicio de sesión.
3. En Acceso a Llaveros, busca **Developer ID Application: <empresa> (<team
   ID>)**, despliégalo para comprobar que la clave privada está, selecciona
   ambos y usa **Exportar** como `developer-id.p12` con una contraseña fuerte.
4. Crea la clave de notarización: en
   [App Store Connect > Users and Access > Integrations](https://appstoreconnect.apple.com/access/integrations/api),
   solicita acceso a la API si lo pide y agrega una **Team Key** con el rol
   **Developer** (usa **App Manager** si la notarización responde 401). Anota el
   **Issuer ID** y el **Key ID**, y descarga `AuthKey_<key ID>.p8`. Se descarga
   una sola vez.
5. Agrega estos secretos al environment `desktop-signing`:

| Secreto                      | Valor                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `MACOS_CERTIFICATE`          | Ejecuta `base64 -i developer-id.p12 \| pbcopy` y pega                        |
| `MACOS_CERTIFICATE_PASSWORD` | La contraseña con que exportaste el `.p12`                                   |
| `APPLE_API_KEY`              | Todo el texto de `AuthKey_<key ID>.p8`, incluidas las líneas `BEGIN` y `END` |
| `APPLE_API_KEY_ID`           | El Key ID                                                                    |
| `APPLE_API_ISSUER_ID`        | El Issuer ID                                                                 |

Limpia el portapapeles y borra las copias locales del `.p12` y del `.p8`, o
guárdalas solo en un gestor de contraseñas. El certificado dura cinco años.

Qué hace el workflow con ellos: importa el certificado en un llavero temporal, y
`apps/desktop/scripts/sign.ts` firma cada binario de `Gyblos.app` con el
hardened runtime y `apps/desktop/resources/entitlements.mac.plist` (solo
`com.apple.security.cs.allow-jit`), envía la app a `notarytool`, espera a Apple
y engrapa el ticket. Luego el job revisa la app con `codesign`, `spctl` y
`stapler`. Después mete la app en un `.dmg`, firma la imagen con la misma
identidad, la notariza, engrapa el ticket, la revisa igual y borra el llavero.
Cada notarización suele tardar minutos, pero puede tardar más; el job permite
una hora para ambas.

## Después de agregar los secretos

1. Ejecuta **Actions > Desktop packages > Run workflow** sobre `develop` y
   aprueba el deployment `desktop-signing` cuando terminen los dos jobs de
   empaquetado. El job de firma de macOS la espera; aprueba otra vez si sigue
   esperando. Una ejecución manual firma, así que usa una notarización y algunas
   firmas. Un pull request no puede disparar este workflow, así que nunca firma.
   Cada release también espera esa aprobación antes de firmar la app de
   escritorio.
2. Descarga los artifacts. En un Mac, descomprime y ejecuta
   `spctl --assess --type execute -vv Gyblos.app`: debe imprimir
   `source=Notarized Developer ID`, igual que
   `spctl --assess --type open --context context:primary-signature -vv gyblos-desktop-darwin-arm64.dmg`.
3. Antes del primer release firmado, revisa la wallet en un Mac: crea una wallet
   desechable en la app actual sin firma, instala encima la versión firmada y
   desbloquea esa wallet. La clave de la wallet se guarda en el Llavero según la
   firma de código de la app, que cambia de ad hoc al Developer ID, así que
   macOS puede pedir una vez permiso de acceso. Anota lo que pide para las notas
   del release.
4. El siguiente tag de release firma sus paquetes de la misma forma. Revisa sus
   paquetes con los mismos comandos: solo una ejecución de release pasa los
   secretos a través de `release-seller-image.yml`, así que una ejecución manual
   no prueba ese camino.

Una configuración parcial hace fallar el job en vez de publicar un paquete sin
firma o a medio firmar: poner cualquier secreto de macOS exige los cinco.
