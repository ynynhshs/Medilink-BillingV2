$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location -LiteralPath $projectRoot

$username = (Read-Host "Billing username to reset").Trim()
$password = Read-Host "New password (at least 12 characters)" -AsSecureString
$passwordAgain = Read-Host "Confirm new password" -AsSecureString

try {
    $plainPassword = (New-Object System.Net.NetworkCredential("", $password)).Password
    $confirmation = (New-Object System.Net.NetworkCredential("", $passwordAgain)).Password
    if ($plainPassword.Length -lt 12) { throw "The password must contain at least 12 characters." }
    if ($plainPassword -cne $confirmation) { throw "The passwords do not match." }

    $env:RESET_USERNAME = $username
    $env:RESET_PASSWORD = $plainPassword
    Remove-Item Env:CHECK_ONLY -ErrorAction SilentlyContinue
    node scripts/reset-password.js
    if ($LASTEXITCODE -ne 0) { throw "The password was not reset. See the message above." }
}
finally {
    Remove-Item Env:RESET_USERNAME, Env:RESET_PASSWORD -ErrorAction SilentlyContinue
    $plainPassword = $null
    $confirmation = $null
    $password.Dispose()
    $passwordAgain.Dispose()
}
