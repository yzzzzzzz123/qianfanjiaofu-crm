@echo off
node "%~dp0local\preview.cjs" start
exit /b %errorlevel%
