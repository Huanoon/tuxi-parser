@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
title 图析 · 停止服务

set "STOPPED="

rem 逐个检查 8787~8789：只有 /api/health 里含 tuxi（确认是图析而不是别的程序）才结束占用端口的进程
for %%P in (8787 8788 8789) do (
  curl.exe -s -m 1 http://localhost:%%P/api/health 2>nul | findstr /c:"tuxi" >nul
  if not errorlevel 1 (
    for /f "tokens=5" %%A in ('netstat -ano ^| findstr ":%%P " ^| findstr LISTENING') do (
      taskkill /PID %%A /F >nul 2>nul && set "STOPPED=1"
    )
  )
)

if defined STOPPED (
  echo 图析服务已停止。
) else (
  echo 图析服务当前没有在运行。
)
ping -n 2 127.0.0.1 >nul
exit /b 0
