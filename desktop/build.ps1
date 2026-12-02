param(
    [string]$OutputDirectory,
    [string]$NodeExecutable
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (!$OutputDirectory) { $OutputDirectory = Join-Path $projectRoot 'dist' }
if (!$NodeExecutable) { $NodeExecutable = (Get-Command node -ErrorAction Stop).Source }
$NodeExecutable = (Resolve-Path -LiteralPath $NodeExecutable).Path
$nodeInfo = (& $NodeExecutable -p 'JSON.stringify({version:process.version,arch:process.arch,major:parseInt(process.versions.node)})') | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $nodeInfo.arch -ne 'x64' -or $nodeInfo.major -lt 20) { throw '打包需要 Node.js 20 或更新版本的 Windows x64 运行时。' }
$metadata = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $projectRoot 'package.json') | ConvertFrom-Json
$packageName = 'GeoKGPlatform-' + $metadata.version + '-win-x64'
$packageRoot = Join-Path $OutputDirectory $packageName
if (Test-Path -LiteralPath $packageRoot) { throw "输出目录已存在，请选择新的 OutputDirectory：$packageRoot" }
$license = Join-Path $PSScriptRoot 'node-LICENSE.txt'
if (!(Test-Path -LiteralPath $license)) { throw '缺少 Node.js 许可文件 desktop/node-LICENSE.txt。' }
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw '找不到 Windows C# 编译器。' }
$app = Join-Path $packageRoot 'app'
$runtime = Join-Path $packageRoot 'runtime'
New-Item -ItemType Directory -Force -Path $app,$runtime | Out-Null
foreach ($name in @('src','server','assets','docs')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $name) -Destination $app -Recurse
}
Copy-Item -LiteralPath (Join-Path $projectRoot 'index.html') -Destination $app
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'server.mjs') -Destination (Join-Path $app 'desktop-server.mjs')
@{name=$metadata.name;version=$metadata.version;type='module';private=$true} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $app 'package.json')
# A fresh package contains only program files, never the developer's runtime DB.
Copy-Item -LiteralPath $NodeExecutable -Destination (Join-Path $runtime 'node.exe')
Copy-Item -LiteralPath $license -Destination (Join-Path $runtime 'Node-LICENSE.txt')
$executable = Join-Path $packageRoot '启动知识图谱平台.exe'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$executable" "/win32manifest:$(Join-Path $PSScriptRoot 'launcher.manifest')" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'Launcher.cs')
if ($LASTEXITCODE -ne 0) { throw '启动程序编译失败。' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '使用说明.txt') -Destination $packageRoot
$commit = (& git -C $projectRoot rev-parse HEAD 2>$null)
@{application=$metadata.name;version=$metadata.version;platform='win-x64';node=$nodeInfo.version;sourceCommit=$commit;builtAt=[DateTime]::UtcNow.ToString('o');entryPoint='启动知识图谱平台.exe'} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $packageRoot 'build-info.json')
Get-ChildItem -LiteralPath $packageRoot -File -Recurse | Sort-Object FullName | ForEach-Object {
    $relative = $_.FullName.Substring($packageRoot.Length + 1).Replace('\','/')
    '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant(),$relative
} | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $packageRoot 'SHA256SUMS.txt')
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = Join-Path $OutputDirectory ($packageName + '.zip')
if (Test-Path -LiteralPath $archive) { throw "压缩包已存在：$archive" }
[IO.Compression.ZipFile]::CreateFromDirectory($packageRoot,$archive,[IO.Compression.CompressionLevel]::Optimal,$true)
Write-Output "程序目录：$packageRoot"
Write-Output "分发压缩包：$archive"
