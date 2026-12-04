@echo off
rem `paseo` is the pre-rename name of the Daseo CLI; it forwards to daseo.cmd.
call "%~dp0daseo.cmd" %*
exit /b %errorlevel%
