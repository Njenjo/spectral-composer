@echo off
cd /d "%~dp0"
start "" /min python serve.py --open
