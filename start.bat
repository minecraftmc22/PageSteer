@echo off
chcp 936 >nul 2>nul
setlocal
title PageSteer - 通用设备驱动中心
cd /d "%~dp0"

echo.
echo   PageSteer · 通用设备驱动中心
echo   需要 PHP 8.0 以上
echo   ----------------------------------------
echo.

set "PHP_EXE="
set "PHP_MIN=80000"
set "PORT=8080"

rem ---- 1. PATH 中的 php.exe ----
for %%P in (php.exe) do call :try "%%~$PATH:P"

rem ---- 2. 常见安装位置 ----
for %%C in (
  "C:\php\php.exe"
  "C:\xampp\php\php.exe"
  "C:\wamp64\bin\php\php.exe"
  "C:\wamp\bin\php\php.exe"
  "D:\xampp\php\php.exe"
  "D:\wamp64\bin\php\php.exe"
  "E:\php\php.exe"
) do call :try "%%~C"

rem ---- 3. phpstudy / laragon / wamp 多版本目录 ----
call :scandir "C:\phpstudy_pro\Extensions\php"
call :scandir "D:\phpstudy_pro\Extensions\php"
call :scandir "E:\phpstudy_pro\Extensions\php"
call :scandir "C:\laragon\bin\php"
call :scandir "D:\laragon\bin\php"
call :scandir "C:\wamp64\bin\php"
call :scandir "C:\wamp\bin\php"

if not defined PHP_EXE (
    echo   [错误] 没有找到 PHP 8.0 以上的 php.exe。
    echo   低于 8.0 的版本会被自动跳过。
    echo.
    echo   解决办法，任选一种：
    echo     1. 把 PHP 8.x 的目录加入系统 PATH 环境变量
    echo     2. 把 PHP 8.x 解压到 C:\php，使 C:\php\php.exe 存在
    echo     3. 用 phpstudy / laragon 装一个 PHP 8.x 版本
    echo.
    echo   下载地址： https://windows.php.net/download/
    echo.
    pause
    exit /b 1
)

echo   使用 PHP: %PHP_EXE%
"%PHP_EXE%" -v 2>nul | findstr /b "PHP"
echo.

rem ---- 端口占用检查 ----
set "PORT_BUSY="
for /f "delims=" %%L in ('netstat -ano ^| findstr /c:":%PORT% " ^| findstr /c:"LISTENING"') do set "PORT_BUSY=1"
if defined PORT_BUSY (
    echo   [提示] 端口 %PORT% 已被占用，可能已经开着另一个实例。
    echo   请先关掉占用该端口的程序，或改掉本脚本开头的 PORT 变量。
    echo   查看命令： netstat -ano ^| findstr :%PORT%
    echo.
    pause
    exit /b 1
)

echo   正在启动本地服务 http://localhost:%PORT%
echo   关闭这个窗口即停止服务。
echo.

start /b "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1500; Start-Process 'http://localhost:%PORT%'"

"%PHP_EXE%" -S localhost:%PORT% -t .
echo.
echo   服务已停止。
pause
exit /b 0

rem ============================================================
rem  :try   检查指定 php.exe 是否为 8.0 以上，是则记为最终使用
rem ============================================================
:try
if defined PHP_EXE exit /b 0
if "%~1"=="" exit /b 0
if not exist "%~1" exit /b 0
set "UD_VER="
"%~1" -r "echo PHP_VERSION_ID;" > "%TEMP%\ud_ver.tmp" 2>nul
if exist "%TEMP%\ud_ver.tmp" set /p "UD_VER="<"%TEMP%\ud_ver.tmp"
del "%TEMP%\ud_ver.tmp" >nul 2>nul
if not defined UD_VER exit /b 0
for /f "delims=0123456789" %%x in ("%UD_VER%") do set "UD_VER="
if not defined UD_VER exit /b 0
if %UD_VER% LSS %PHP_MIN% exit /b 0
set "PHP_EXE=%~1"
exit /b 0

rem ============================================================
rem  :scandir   遍历目录下所有子目录里的 php.exe
rem ============================================================
:scandir
if defined PHP_EXE exit /b 0
if not exist "%~1" exit /b 0
for /d %%D in ("%~1\*") do call :try "%%~D\php.exe"
exit /b 0
