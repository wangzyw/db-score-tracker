param(
  [Parameter(Mandatory=$true)][string]$ObsSdk,
  [Parameter(Mandatory=$true)][string]$Tessdata,
  [string]$VcpkgRoot=$env:VCPKG_ROOT
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$root=$PSScriptRoot
$build=Join-Path $root 'build/windows-x64'
if (!$VcpkgRoot) { throw 'Set VCPKG_ROOT to a bootstrapped vcpkg directory.' }
$toolchain=(Resolve-Path (Join-Path $VcpkgRoot 'scripts/buildsystems/vcpkg.cmake')).Path
$ObsSdk=(Resolve-Path $ObsSdk).Path
$Tessdata=(Resolve-Path $Tessdata).Path
foreach ($file in 'eng.traineddata','jpn.traineddata','LICENSE') {
  if (!(Test-Path (Join-Path $Tessdata $file) -PathType Leaf)) { throw "Missing tessdata_fast/$file" }
}
Get-Command cmake,ctest,dumpbin -ErrorAction Stop | Out-Null
function Run([string]$Program, [string[]]$Argv) {
  & $Program @Argv
  if ($LASTEXITCODE -ne 0) { throw "$Program exited $LASTEXITCODE" }
}
Run cmake @('-S',$root,'-B',$build,'-G','Visual Studio 17 2022','-A','x64',
  "-DCMAKE_TOOLCHAIN_FILE=$toolchain","-DVCPKG_MANIFEST_DIR=$root/windows",
  '-DVCPKG_TARGET_TRIPLET=x64-windows-static-md',"-DCMAKE_PREFIX_PATH=$ObsSdk",
  "-DIIDX_TESSDATA_DIR=$Tessdata")
Run cmake @('--build',$build,'--config','Release','--parallel')
Run ctest @('--test-dir',$build,'-C','Release','--output-on-failure')
$stage=Join-Path $build ("stage-"+[guid]::NewGuid().ToString('N'))
$plugin=Join-Path $stage 'iidx-dog-tracker'
Run cmake @('--install',$build,'--config','Release','--prefix',$plugin)
$dll=Join-Path $plugin 'iidx-dog-tracker.dll'
$exports=& dumpbin /exports $dll
if ($LASTEXITCODE -ne 0) { throw 'Cannot read plugin exports' }
foreach ($name in 'obs_module_set_pointer','obs_module_ver','obs_module_load','obs_module_unload','obs_module_name','obs_module_description') {
  if (!($exports -match "\s$name(\s|$)")) { throw "Missing OBS export $name" }
}
Run dumpbin @('/dependents',$dll)
$licenses=Join-Path $plugin 'data/licenses'
New-Item -ItemType Directory -Path $licenses | Out-Null
Copy-Item (Join-Path $Tessdata 'LICENSE') (Join-Path $licenses 'tessdata_fast.txt')
Get-ChildItem "$build/vcpkg_installed/x64-windows-static-md/share" -Directory | ForEach-Object {
  $license=Join-Path $_.FullName 'copyright'
  if (Test-Path $license) { Copy-Item $license (Join-Path $licenses ($_.Name+'.txt')) }
}
Get-FileHash $dll -Algorithm SHA256
Write-Host "Test staging only: $plugin. Check dependencies and replay in isolated OBS before release."
