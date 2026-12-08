# WebView2 SDK

Microsoft.Web.WebView2 1.0.4370.26, BSD-3-Clause (`LICENSE.txt`, `NOTICE.txt`). The DLLs are signed by Microsoft and copied unchanged from the NuGet package; the loader is the x64 build.

| File | SHA-256 |
|---|---|
| Microsoft.Web.WebView2.Core.dll | `43319abb99f77a74cc7e05c987e8e3dc9029bfd95bb2bbb9eef61c4976998313` |
| Microsoft.Web.WebView2.WinForms.dll | `ad7fa76950f997368c17e8cc83cbaa2e75f8f9b4e66ad793ced7db82cb66caec` |
| WebView2Loader.dll | `37996d81f0f3a13e93549f74f722fce25d70b00e93e4a470c34b75d7231bfd1d` |

`scripts/desktop-build.mjs` checks these hashes and stops on any change. To update, replace all three files from one SDK release, update the table and the hashes in the build script, and record the version in ADR 0024.
