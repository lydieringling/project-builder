# Run once when provisioning the intended Worklane registration.
#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Replace)
$ErrorActionPreference = 'Stop'
$issuer = [uri]$env:OPEN_AUTH_ISSUER
if (!$issuer.IsAbsoluteUri -or $issuer.UserInfo -or $issuer.Query -or $issuer.Fragment -or
    ($issuer.Scheme -ne 'https' -and !($issuer.Scheme -eq 'http' -and $issuer.IsLoopback -and $env:APP_ENV -in 'test','development'))) {
    throw '需要 HTTPS 的 OpenAuth issuer。仅开发或测试允许回环 HTTP。'
}
if (!$env:OPEN_AUTH_REGISTRATION_ID -or !$env:OPEN_AUTH_APPLICATION_CREDENTIAL) {
    throw '需要指定目标登记 ID 和应用凭证。'
}
$base = $issuer.GetLeftPart([UriPartial]::Authority) + '/v2/application'
$options = @{
    Headers = @{ Authorization = "Bearer $env:OPEN_AUTH_APPLICATION_CREDENTIAL" }
    MaximumRedirection = 0
    TimeoutSec = 15
}
$status = Invoke-RestMethod @options -Uri "$base/status"
if ($status.registration_id -ne $env:OPEN_AUTH_REGISTRATION_ID -or $status.state -ne 'active' -or $status.session_policy -ne 'autonomous') {
    throw '凭证未对应指定的活动自主登记。'
}
$brand = Invoke-WebRequest @options -Uri "$base/branding"
if (($brand.Content | ConvertFrom-Json).has_logo -and !$Replace) {
    Write-Output '已配置 Logo，保留原图。'
    return
}
$etag = $brand.Headers.ETag[0]
if (!$etag) { throw '未收到品牌版本。' }
$options.Headers['If-Match'] = $etag
$options.Headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
$asset = Join-Path $PSScriptRoot '../../frontend/src/assets/brand/worklane-mark.png'
$result = Invoke-RestMethod @options -Uri "$base/branding/logo" -Method Put -ContentType 'image/png' -InFile $asset
if (!$result.has_logo) { throw '未确认 Logo 写入。' }
Write-Output "Worklane Logo 已更新，品牌版本 $($result.branding_version)"
