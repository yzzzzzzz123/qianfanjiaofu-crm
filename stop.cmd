@echo off
node "%~dp0local\preview.cjs" stop
exit /b %errorlevel%
