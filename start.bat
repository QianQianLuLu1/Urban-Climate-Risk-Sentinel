@echo off
rem 世界城市 · 八城地球互动展厅 —— 本地启动脚本（Windows）
rem 用法：start.bat [--offline]
rem   默认在线模式（真实上游数据）；--offline 进入离线演示模式（data/samples 冻结样例、零外联，
rem   页面顶部显示"离线演示模式"横幅）。端口默认 8787，可用环境变量 PORT 覆盖。
setlocal
cd /d "%~dp0"
set ARGS=
set MODE=online
for %%a in (%*) do (
  if /i "%%a"=="--offline" ( set MODE=offline& set ARGS=--offline )
)

where node >nul 2>nul
if errorlevel 1 (
  echo [start] 未找到 Node.js，请先安装 Node.js 18 及以上版本：https://nodejs.org/zh-cn
  pause
  exit /b 1
)
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 18 (
  echo [start] Node 版本过低（运行 node -v 查看），需要 18 及以上
  pause
  exit /b 1
)

if "%PORT%"=="" set PORT=8787
if exist .env echo [start] 已检测到 .env（serve.mjs 启动时自动加载；密钥仅服务端内存使用，不落盘不写日志）
echo [start] 模式: %MODE% · http://localhost:%PORT%
start "八城地球展厅 · 本地服务（关闭此窗口即停止）" cmd /k node serve.mjs %ARGS%

set /a i=0
:probe
timeout /t 1 /nobreak >nul
node -e "fetch('http://127.0.0.1:%PORT%/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" && goto ready
set /a i+=1
if %i% lss 30 goto probe
echo [start] 服务未就绪，请查看服务窗口日志
pause
exit /b 1

:ready
start "" http://localhost:%PORT%
echo [start] 已在浏览器打开 http://localhost:%PORT%
timeout /t 3 /nobreak >nul
