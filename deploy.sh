#!/usr/bin/env bash
# Universal Voice Bot 1-Click Deployment Helper Script

echo "======================================================="
echo "   🚀 UNIVERSAL VOICE AI BOT - DEPLOYMENT HELPER"
echo "======================================================="

if [ -f .env ]; prefix; then
  echo "Found local .env file."
else
  echo "[!] Notice: Ensure DEEPGRAM_API_KEY environment variable is set on your cloud provider."
fi

echo ""
echo "Select Deployment Platform:"
echo " 1) Railway (Recommended for WebSockets)"
echo " 2) Vercel"
echo " 3) Docker Local/Cloud Build"
echo ""

read -p "Enter choice (1-3): " choice

case $choice in
  1)
    echo "Deploying to Railway..."
    npx railway up || echo "Install Railway CLI via: npm i -g @railway/cli"
    ;;
  2)
    echo "Deploying to Vercel..."
    npx vercel --prod || echo "Install Vercel CLI via: npm i -g vercel"
    ;;
  3)
    echo "Building Docker container..."
    docker build -t universal-voice-bot .
    echo "Running container on port 3000..."
    docker run -d -p 3000:3000 --env-file .env --name universal-voice-bot universal-voice-bot
    echo "Container running at http://localhost:3000"
    ;;
  *)
    echo "Invalid option. Exiting."
    exit 1
    ;;
esac
