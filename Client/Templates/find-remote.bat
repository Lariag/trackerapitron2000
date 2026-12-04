@echo off
rem Sets REMOTE_HOME, where the remote tracker's repository (trackerapitron2000) is on this machine: the path in
rem remote-tool-path.txt next to this file (written by its Client\install.py, local to each machine and ignored by
rem git). Called by the remote launchers.
if not exist "%~dp0remote-tool-path.txt" (
    echo find-remote.bat: the remote tracker is not set up here; run trackerapitron2000's Client\install.py 1>&2
    exit /b 1
)
set /p REMOTE_HOME=<"%~dp0remote-tool-path.txt"
if not exist "%REMOTE_HOME%\Client\track_client.py" (
    echo find-remote.bat: no remote tracker client at "%REMOTE_HOME%" 1>&2
    exit /b 1
)
exit /b 0
