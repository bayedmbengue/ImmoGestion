@echo off
chcp 65001 >nul
title ImmoGestion - lancement
rem Lance ImmoGestion a partir du code de ce dossier (version a jour).
rem Ne modifie aucun parametre de Windows.
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 goto pasnode

if exist "node_modules\electron" goto lancer
echo Premiere utilisation : installation des composants, merci de patienter...
call npm install
if errorlevel 1 goto erreur

:lancer
echo Ouverture d'ImmoGestion...
call npm start
if errorlevel 1 goto erreur
exit /b 0

:pasnode
echo.
echo Node.js n'est pas installe sur cet ordinateur.
echo Installez la version LTS depuis https://nodejs.org puis relancez ce fichier.
echo.
pause
exit /b 1

:erreur
echo.
echo Une erreur s'est produite. Faites une capture de cette fenetre et envoyez-la a Claude.
echo.
pause
exit /b 1
