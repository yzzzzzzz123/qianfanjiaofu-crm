@echo off
node "%~dp0local\preview.cjs" status
exit /b %errorlevel%
