@echo off
chcp 65001 >nul
title ImmoGestion - creation de l'installateur
rem Fabrique un nouvel installateur ImmoGestion dans le dossier "dist".
rem Ne modifie aucun parametre de Windows et n'installe rien.
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 goto pasnode

if exist "node_modules\electron-builder" goto creer
echo Installation des composants, merci de patienter...
call npm install
if errorlevel 1 goto erreur

:creer
echo Creation de l'installateur en cours, cela peut prendre quelques minutes...
call npm run dist
if errorlevel 1 goto erreur
echo.
echo Termine ! Le dossier "dist" va s'ouvrir.
echo Double-cliquez sur "ImmoGestion Setup ... .exe" pour mettre a jour l'application installee.
echo.
start "" explorer "%~dp0dist"
pause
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
