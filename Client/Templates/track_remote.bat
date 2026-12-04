@echo off
rem This project's tracker on the remote tracker server: the same commands as track.bat, run by the server, as
rem Tracker\track_remote.bat --user NAME <command>. Every command names its user, reads too. Like track.bat, it
rem goes through cmd, which keeps only the first line of an argument: multi-line texts go through stdin.
setlocal
call "%~dp0find-tracker.bat" || exit /b 1
call "%TRACKER_HOME%\Tracker\env.bat" || exit /b 1
call "%~dp0find-remote.bat" || exit /b 1
python "%REMOTE_HOME%\Client\track_client.py" --dir "%~dp0." %*
