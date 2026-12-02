using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Showbase {
    internal static class Updates {
        internal static readonly Version Current = new Version(0, 2, 0);
        const string Base = "https://github.com/STREAMPROJECTS/showbase/releases/download/";
        const int MaxBytes = 100 * 1024 * 1024;
        internal sealed class Manifest {
            public string version { get; set; }
            public string platform { get; set; }
            public string sha256 { get; set; }
            public int bytes { get; set; }
        }
        static HttpClient Client() {
            var client = new HttpClient(new HttpClientHandler { UseCookies = false });
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Showbase-Host/0.2.0");
            client.Timeout = TimeSpan.FromSeconds(40);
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
            return m;
        }
        internal static async Task<Manifest> Check() {
            using(var client=Client()) {
                var raw=await client.GetStringAsync("https://api.github.com/repos/STREAMPROJECTS/showbase/releases?per_page=10");
                var releases=new JavaScriptSerializer().Deserialize<List<Dictionary<string, object>>>(raw);
                Version newest=null;
                foreach(var release in releases) {
                    var tag=Convert.ToString(release["tag_name"]);
                    Version version;
                    if(tag.StartsWith("v") && Version.TryParse(tag.Substring(1),out version) &&
                       tag=="v"+version.ToString() && (newest==null || version>newest)) newest=version;
                }
                if(newest==null) throw new InvalidDataException("Выпуск отсутствует.");
                var path=Base+"v"+newest+"/";
                var data=await client.GetByteArrayAsync(path+"updates.json");
                var signature=await client.GetByteArrayAsync(path+"updates.sig");
                return Verify(data,signature,"v"+newest);
            }
        }
        internal static async Task<string> Download(Manifest m) {
            var folder=Path.Combine(Path.GetTempPath(),"Showbase-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            var path=Path.Combine(folder,"Showbase-Alpha-Setup.exe");
            try {
                using(var client=Client())
                using(var response=await client.GetAsync(Base+"v"+m.version+"/Showbase-Alpha-Setup.exe",HttpCompletionOption.ResponseHeadersRead)) {
                    response.EnsureSuccessStatusCode();
                    using(var input=await response.Content.ReadAsStreamAsync())
                    using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                        var buf=new byte[65536]; int size=0,count;
                        while((count=await input.ReadAsync(buf,0,buf.Length))>0){
                            size+=count;
                            if(size>m.bytes) throw new InvalidDataException();
                            await output.WriteAsync(buf,0,count);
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
