using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Threading;
using System.Globalization;
using System.Web.Script.Serialization;

namespace Showbase {
    internal static class Updates {
        internal static readonly Version Current = new Version(ReleaseInfo.Version);
        const string Base = "https://github.com/STREAMPROJECTS/showbase/releases/download/";
        const int MaxBytes = 100 * 1024 * 1024;
        internal sealed class Manifest {
            public string version { get; set; }
            public string platform { get; set; }
            public string sha256 { get; set; }
            public int bytes { get; set; }
            public string expiresUtc { get; set; }
        }
        static HttpClient Client() {
            var client = new HttpClient(new HttpClientHandler { UseCookies = false });
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Showbase-Host/" + ReleaseInfo.Version);
            client.Timeout = TimeSpan.FromSeconds(40);
            client.MaxResponseContentBufferSize = 1024 * 1024;
            return client;
        }
        internal static Manifest Verify(byte[] data, byte[] signature, string tag) {
            if(data.Length > 4096 || signature.Length != 384) throw new InvalidDataException();
            using(var signer = new RSACryptoServiceProvider(new CspParameters(24)))
            using(var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("release-public.xml"))) {
                signer.PersistKeyInCsp=false;
                signer.FromXmlString(reader.ReadToEnd());
                if(!signer.VerifyData(data, "SHA256", signature)) throw new CryptographicException("Некорректная подпись обновления.");
            }
            var m = new JavaScriptSerializer().Deserialize<Manifest>(Encoding.UTF8.GetString(data));
            Version parsed;
            if (m == null || !Version.TryParse(m.version, out parsed) || "v"+parsed.ToString()!=tag ||
                m.platform!="windows-x64" || m.bytes<1 || m.bytes>MaxBytes ||
                !System.Text.RegularExpressions.Regex.IsMatch(m.sha256 ?? "", "^[0-9a-f]{64}$")) throw new InvalidDataException();
            EnsureFresh(m);
            return m;
        }
        static void EnsureFresh(Manifest m) {
            if(new Version(m.version) >= new Version(0,3,0)) {
                DateTimeOffset expires;
                if(!DateTimeOffset.TryParseExact(m.expiresUtc, "yyyy-MM-dd'T'HH:mm:ss'Z'",CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,out expires) || expires <= DateTimeOffset.UtcNow) throw new InvalidDataException("Истёк срок действия манифеста обновления.");
            }
        }
        internal static async Task<Manifest> Check() {
            using(var client=Client()) {
                Version newest=null;
                for(int page=1; page<=3; page++) {
                var raw=await client.GetStringAsync("https://api.github.com/repos/STREAMPROJECTS/showbase/releases?per_page=30&page="+page);
                var releases=new JavaScriptSerializer().Deserialize<List<Dictionary<string, object>>>(raw);
                foreach(var release in releases) {
                    if (release.ContainsKey("draft") && Object.Equals(release["draft"], true)) continue;
                    var tag=Convert.ToString(release["tag_name"]);
                    Version version;
                    if(tag.StartsWith("v") && Version.TryParse(tag.Substring(1),out version) &&
                       tag=="v"+version.ToString() && (newest==null || version>newest)) newest=version;
                }
                if(releases.Count<30) break;
                }
                if(newest==null) throw new InvalidDataException("Выпуск отсутствует.");
                var path=Base+"v"+newest+"/";
                var data=await client.GetByteArrayAsync(path+"updates.json");
                var signature=await client.GetByteArrayAsync(path+"updates.sig");
                return Verify(data,signature,"v"+newest);
            }
        }
        internal static void LaunchVerified(string path, Manifest m, string arguments = "") {
            EnsureFresh(m);
            if(new Version(m.version)<=Current) throw new InvalidDataException("Обновление должно быть новее установленной версии.");
            using(var file=new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using(var digest=SHA256.Create()) {
                if(file.Length!=m.bytes || !String.Equals(BitConverter.ToString(digest.ComputeHash(file)).Replace("-",""),m.sha256,StringComparison.OrdinalIgnoreCase))
                    throw new CryptographicException("Контрольная сумма установщика изменилась.");
                EnsureFresh(m);
                Process.Start(new ProcessStartInfo(path, arguments){ UseShellExecute=false });
            }
        }
        internal static async Task<string> Download(Manifest m) {
            EnsureFresh(m);
            if(new Version(m.version)<=Current) throw new InvalidDataException("Обновление должно быть новее установленной версии.");
            const string name="Showbase-Alpha-Setup.exe";
            // The installers of earlier updates have done their work.
            foreach(var old in Directory.GetDirectories(Path.GetTempPath(),"Showbase-*"))
                if(System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(old),@"\AShowbase-[0-9a-f]{32}\z"))
                    try { File.Delete(Path.Combine(old,name)); Directory.Delete(old); }
                    catch(IOException) {}
                    catch(UnauthorizedAccessException) {}
            var folder=Path.Combine(Path.GetTempPath(),"Showbase-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            var path=Path.Combine(folder,name);
            try {
                using(var client=Client())
                using(var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(3)))
                using(var response=await client.GetAsync(Base+"v"+m.version+"/Showbase-Alpha-Setup.exe",HttpCompletionOption.ResponseHeadersRead, deadline.Token))
                using(deadline.Token.Register(response.Dispose)) {
                    response.EnsureSuccessStatusCode();
                    using(var input=await response.Content.ReadAsStreamAsync())
                    using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                        var buf=new byte[65536]; int size=0,count;
                        while((count=await input.ReadAsync(buf,0,buf.Length,deadline.Token))>0){
                            size+=count;
                            if(size>m.bytes) throw new InvalidDataException();
                            await output.WriteAsync(buf,0,count,deadline.Token);
                        }
                        if(size!=m.bytes) throw new InvalidDataException();
                    }
                }
                using(var sha=SHA256.Create())
                using(var file=File.OpenRead(path))
                    if(BitConverter.ToString(sha.ComputeHash(file)).Replace("-","").ToLowerInvariant()!=m.sha256) throw new CryptographicException("Контрольная сумма обновления не совпала.");
                return path;
            } catch { if(File.Exists(path)) File.Delete(path); throw; }
        }
    }
}
