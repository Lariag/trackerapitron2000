@echo off
rem The tracker GUI for this project on the remote tracker server: the same window as tracker_gui.bat, its every
rem call run by the server through the client. Its arguments go to the window: --user NAME is who it works as
rem (every remote call needs one), and can be written into the line below.
setlocal
call "%~dp0find-tracker.bat" || exit /b 1
call "%TRACKER_HOME%\Tracker\env.bat" || exit /b 1
call "%~dp0find-remote.bat" || exit /b 1
start "" pythonw "%TRACKER_HOME%\TrackerGui\main.py" --dir "%~dp0." --remote "%REMOTE_HOME%\Client\track_client.py" %*
