# Non-Tech Guide: How to Deploy Your Voice AI App to Vercel in 2 Minutes

This guide shows you how to deploy the entire **Universal Voice AI Bot** app and **Admin Dashboard** to [Vercel](https://vercel.com) completely for free with **zero coding required**.

---

### Step 1: Upload Your Code to GitHub

1. Go to [GitHub.com](https://github.com) and log in (or sign up for a free account).
2. Click the **"+"** icon in the top right corner ➔ Select **New repository**.
3. Name your repository `universal-voice-bot` and click **Create repository**.
4. Upload the files in the `universal-voice-bot` folder to your GitHub repository.

---

### Step 2: Connect GitHub to Vercel (1-Click Import)

1. Go to [Vercel.com](https://vercel.com) and click **Sign Up** ➔ Choose **Continue with GitHub**.
2. Once logged in, click **Add New...** ➔ **Project**.
3. Under **Import Git Repository**, select your `universal-voice-bot` repository and click **Import**.

---

### Step 3: Add Your Environment Keys & Click Deploy!

1. Before clicking Deploy, scroll down to the **Environment Variables** section on Vercel.
2. Add your 3 keys as shown below:

| Key Name | Value | Description |
| --- | --- | --- |
| `DEEPGRAM_API_KEY` | `your_deepgram_key` | Your Deepgram API key |
| `LLM_BASE_URL` | `https://api.hcnsec.cn/v1` | Custom LLM API URL |
| `LLM_API_KEY` | `sk-pWpkatI88Co...` | Your hcnsec API key |
| `LLM_MODEL` | `DeepSeek-V4-Flash` | Default AI model |

3. Click **Deploy**!
4. In under 60 seconds, Vercel will give you a live public URL (e.g. `https://universal-voice-bot.vercel.app`).

---

### Step 4: Access Your Admin Dashboard Live

Once deployed, visit your live admin dashboard at:

```text
https://YOUR-VERCEL-APP-NAME.vercel.app/admin.html
```

Here you can visually change your AI voices, customize system prompts, test the bot live, and copy embed codes for your clients!
