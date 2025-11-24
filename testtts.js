// save as test-tts.js and run with: node test-tts.js
const fs = require('fs');
const path = require('path');
const axios = require('axios').create({ timeout: 120000 });

const BASE_URL = 'http://192.168.0.13:8001';
const TEXT = 'Hello! This is a quick TTS sanity check.';
const LANGUAGE = 'English'; // one of the supported names
const FORMAT = 'wav';

(async () => {
  console.log('Starting TTS test...');
  try {
    console.log('Sending TTS request...');
    const ttsResponse = await axios.post(
      `${BASE_URL.replace(/\/$/, '')}/tts`,
      { text: TEXT, language: LANGUAGE, format: FORMAT }
    );

    console.log('Parsing TTS response...');
    const data = ttsResponse.data;
    if (!data || data.status !== 'success' || !data.file) {
      throw new Error(`Unexpected response: ${JSON.stringify(data)}`);
    }

    console.log('Downloading generated audio...');
    const fileUrl = data.file.startsWith('http')
      ? data.file
      : `${BASE_URL.replace(/\/$/, '')}/${data.file.replace(/^\//, '')}`;

    const audioResp = await axios.get(fileUrl, { responseType: 'arraybuffer' });
    const outPath = path.join(__dirname, `tts-${Date.now()}.${FORMAT}`);
    fs.writeFileSync(outPath, Buffer.from(audioResp.data));

    console.log(`TTS audio saved to ${outPath}`);
    console.log('TTS test succeeded.');
  } catch (err) {
    console.error('TTS test failed:', err.message || err);
  }
})();