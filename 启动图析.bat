@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
title 图析 · 启动器

set "URL=http://localhost:8787/"
set "HEALTH=http://localhost:8787/api/health"

rem ---------- 1) 找 Node：PATH 里没有时，再找常见安装位置 ----------
set "NODE_EXE="
for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE if exist "%~dp0node.exe" set "NODE_EXE=%~dp0node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%NVM_SYMLINK%\node.exe" set "NODE_EXE=%NVM_SYMLINK%\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\scoop\apps\nodejs\current\node.exe" set "NODE_EXE=%USERPROFILE%\scoop\apps\nodejs\current\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\.volta\bin\node.exe" set "NODE_EXE=%USERPROFILE%\.volta\bin\node.exe"
if not defined NODE_EXE if exist "%APPDATA%\nvm\current\node.exe" set "NODE_EXE=%APPDATA%\nvm\current\node.exe"
if not defined NODE_EXE for /d %%D in ("%LOCALAPPDATA%\Programs\nodejs\*") do if exist "%%~fD\node.exe" set "NODE_EXE=%%~fD\node.exe"
if not defined NODE_EXE (
  echo 没有找到 Node.js。请先安装 Node 22 及以上再双击本文件；也可以在本目录手动运行 node server.js 查看报错。
  pause
  exit /b 1
)

rem ---------- 2) 已经在运行？直接打开浏览器 ----------
curl.exe -s -m 1 %HEALTH% 2>nul | findstr /c:"tuxi" >nul
if not errorlevel 1 (
  echo 图析已经在运行，正在打开浏览器…
  if not defined TUXI_NOOPEN start "" "%URL%"
  exit /b 0
)

echo 正在启动图析服务（会弹出一个最小化的黑色窗口，最小化放着即可；关掉那个窗口就停止服务）…
start "TuxiServer - close this window to stop" /min "%NODE_EXE%" server.js

rem ---------- 3) 等健康检查通过（最多约 20 秒） ----------
for /l %%i in (1,1,20) do (
  curl.exe -s -m 1 %HEALTH% 2>nul | findstr /c:"tuxi" >nul
  if not errorlevel 1 goto :open
  ping -n 2 127.0.0.1 >nul
)
echo 服务没有在预期时间内启动。
echo 使用的 Node：%NODE_EXE%
echo 请在本目录手动运行 "%NODE_EXE%" server.js 查看报错。
pause
exit /b 1

:open
echo 图析已启动：%URL%
echo 使用的 Node：%NODE_EXE%
if not defined TUXI_NOOPEN start "" "%URL%"
exit /b 0
