const { makeWASocket, useMultiFileAuthState, DisconnectReason, downloadContentFromMessage } = require('@whiskeysockets/baileys');
const pino = require('pino');
const { Groq } = require('groq-sdk');

// Inisialisasi Groq API
const groq = new Groq({ apiKey: 'YOU_KEY' });

async function streamToBuffer(stream) {
    let buffer = Buffer.alloc(0);
    for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
    }
    return buffer;
}

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('session_wa');

    const sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['Ubuntu', 'Chrome', '20.0.04']
    });

    sock.ev.on('creds.update', saveCreds);

    if (!sock.authState.creds.registered) {
        const nomorWA = '6285764190839'; 
        setTimeout(async () => {
            try {
                let code = await sock.requestPairingCode(nomorWA);
                code = code?.match(/.{1,4}/g)?.join('-') || code;
                console.log(`\n===================================`);
                console.log(`[!] KODE TAUTAN KAMU: ${code}`);
                console.log(`===================================\n`);
            } catch (err) {
                console.log('[!] Gagal meminta kode pairing:', err);
            }
        }, 4000);
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        
        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.log(`[!] Koneksi terputus (Status: ${statusCode}). Mencoba menghubungkan kembali...`);
            if (shouldReconnect) {
                connectToWhatsApp();
            } else {
                console.log('[!] Sesi telah habis/logout. Silakan pairing ulang.');
                connectToWhatsApp();
            }
        } else if (connection === 'open') {
            console.log('\n[✓] BERHASIL! BOT AI ULTIMATE SIAP! (Qwen Groq + Image Generator)\n');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type === 'notify' || type === 'append') {
            const msg = messages[0];
            if (!msg || !msg.message) return;

            const from = msg.key.remoteJid;
            const isGroup = from.endsWith('@g.us');

            let text = (
                msg.message.conversation ||
                msg.message.extendedTextMessage?.text ||
                msg.message.imageMessage?.caption ||
                ''
            ).trim();

            if (!text) return;

            console.log(`\n--------------------------------------------------`);
            console.log(`📩 [PESAN MASUK] Dari: ${from}`);
            console.log(`💬 [ISI PESAN]  : "${text}"`);
            console.log(`--------------------------------------------------`);

            if (!text.startsWith('.')) {
                console.log(`[LOG] Pesan diabaikan karena tidak memakai awalan titik (.)`);
                return;
            }

            const fullCommand = text.slice(1).trim();
            const command = fullCommand.split(' ')[0].toLowerCase();
            const args = fullCommand.split(' ').slice(1).join(' ');

            console.log(`⚙️ [EKSEKUSI PERINTAH]: .${command}`);
            await sock.sendPresenceUpdate('composing', from);

            // 1. FITUR START / MENU (.start / .menu)
            if (command === 'start' || command === 'menu' || command === 'help') {
                const startMessage = `Halo! Saya Mini, asisten AI publik yang cerdas, cepat, dan serba bisa. Saya dikembangkan khusus oleh Mersi untuk membantu siapa saja, baik di chat pribadi maupun grup.

*Apa saja yang bisa Mini lakukan?*
• *Tanya Jawab & Diskusi*: Menjawab pertanyaan umum, sains, pemrograman, hingga analisis masalah.
• *Pembuatan Kode / HTML*: Membuat kodingan utuh (HTML, CSS, JS, Python, dll) yang bersih dan siap disalin.
• *Analisis Gambar*: Mengirim gambar lalu bertanya apa isi gambar tersebut.
• *Generate Gambar AI*: Mengubah deskripsi teks menjadi gambar visual.

*Perintah Utama Bot:*
1. .start - Menampilkan pesan perkenalan & panduan bot ini.
2. .gambar [deskripsi] atau .img [deskripsi] - Membuat gambar baru sesuai imajinasi kamu.
3. .[pertanyaan kamu] - Bertanya apa saja kepada AI secara langsung.

Silakan gunakan perintah di atas untuk memulai!`;

                await sock.sendMessage(from, { text: startMessage });
                return;
            }

            // 2. FITUR GENERATE GAMBAR AI (.gambar [prompt])
            if (command === 'gambar' || command === 'img') {
                if (!args) {
                    await sock.sendMessage(from, { text: 'Format Salah!\n\nContoh: .gambar mobil mercy balap futuristik' });
                    return;
                }

                try {
                    console.log(`🎨 [PROSES GAMBAR] Generating prompt: "${args}"...`);
                    await sock.sendMessage(from, { text: 'Sedang membuat gambar AI, tunggu sebentar...' });
                    
                    const randomSeed = Math.floor(Math.random() * 1000000);
                    const imageUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(args)}?width=1080&height=1080&nologo=true&seed=${randomSeed}`;

                    await sock.sendMessage(from, { 
                        image: { url: imageUrl }, 
                        caption: `Hasil Gambar AI untuk: "${args}"`
                    });
                    console.log(`✅ [SUKSES GAMBAR] Berhasil dikirim ke ${from}`);
                } catch (err) {
                    console.error('❌ [ERROR GAMBAR]:', err);
                    await sock.sendMessage(from, { text: 'Gagal membuat gambar, coba lagi nanti.' });
                }
                return;
            }

            // 3. FITUR CHAT AI & DETEKSI GAMBAR (Qwen 3.6)
            try {
                let userContent = [];
                const isImage = msg.message.imageMessage || msg.message.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage;

                if (isImage) {
                    console.log('🖼️ [PROSES GAMBAR] Mendownload gambar untuk dianalisis...');
                    const imgTarget = msg.message.imageMessage ? msg.message.imageMessage : msg.message.extendedTextMessage.contextInfo.quotedMessage.imageMessage;
                    const stream = await downloadContentFromMessage(imgTarget, 'image');
                    const buffer = await streamToBuffer(stream);
                    const base64Image = buffer.toString('base64');

                    userContent = [
                        { type: "text", text: fullCommand || "Jelaskan gambar ini secara detail dan rapi." },
                        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64Image}` } }
                    ];
                } else {
                    userContent = fullCommand;
                }

                console.log(`🤖 [PROSES AI] Mengirim permintaan ke Groq (Qwen 3.6)...`);

                const systemPrompt = `Kamu adalah Mini, asisten AI publik yang dikembangkan oleh Mersi. Kamu ramah, profesional, cepat, dan netral untuk seluruh pengguna WhatsApp.

ATURAN PENTING FORMAT & PERILAKU:
1. IDENTITAS: Kamu dikembangkan oleh Mersi. DILARANG memanggil nama pengguna secara personal kecuali pengguna mengenalkan dirinya terlebih dahulu.
2. DILARANG KERAS MENGGUNAKAN SINGLE BACKTICK (\`) untuk teks biasa.
3. FORMAT BOLD: Gunakan tanda bintang tungGAL (*teks*). DILARANG KERAS menggunakan bintang ganda (**teks**).
4. EMOJI: Gunakan emoji secukupnya dan wajar. DILARANG lebay di setiap baris.
5. KODE / HTML / SCRIPT:
   - Jika pengguna meminta kodingan (HTML/CSS/JS/dll), LANGSUNG berikan kode utuh dalam tripple backtick (\`\`\`html ... \`\`\`) tanpa penjelasan pembuka/penutup bahasa Inggris.
6. HANYA KELUARKAN JAWABAN AKHIR BAHASA INDONESIA. DILARANG KERAS MENAMPILKAN PROSES PEMIKIRAN / THINKING / REASONING IN ENGLISH.`;

                const chatCompletion = await groq.chat.completions.create({
                    messages: [
                        {
                            role: "system",
                            content: systemPrompt
                        },
                        {
                            role: "user",
                            content: userContent
                        }
                    ],
                    model: "qwen/qwen3.6-27b",
                    temperature: 0.3,
                    max_completion_tokens: 1500,
                    top_p: 0.95,
                });

                let aiReply = chatCompletion.choices[0]?.message?.content || "Maaf, Mini tidak mendapatkan respon dari AI.";

                // PEMBERSIHAN STRUKTUR REASONING / THINKING
                aiReply = aiReply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
                if (aiReply.includes("</thought>")) {
                    aiReply = aiReply.split("</thought>").pop().trim();
                }
                if (aiReply.includes("</think>")) {
                    aiReply = aiReply.split("</think>").pop().trim();
                }

                // MERAPIKAN FORMAT BOLD DARI ** MENJADI *
                aiReply = aiReply.replace(/\*\*(.*?)\*\*/g, '*$1*');

                // MENGHILANGKAN SINGLE BACKTICK DARI TEKS BIASA BIAR TIDAK MEMBUAT BOX BACKGROUND ABU-ABU
                // (Mengecualikan blok kode triple backticks)
                const codeBlockRegex = /```[\s\S]*?```/g;
                const codeBlocks = [];
                aiReply = aiReply.replace(codeBlockRegex, (match) => {
                    codeBlocks.push(match);
                    return `___CODE_BLOCK_${codeBlocks.length - 1}___`;
                });

                aiReply = aiReply.replace(/`/g, ''); // Hapus semua single backtick di luar blok kode

                // Kembalikan blok kode utuh
                aiReply = aiReply.replace(/___CODE_BLOCK_(\d+)___/g, (_, index) => codeBlocks[index]);

                console.log(`📤 [AI BALAS]: "${aiReply.substring(0, 80)}..."`);

                await sock.sendMessage(from, { text: aiReply });
                console.log(`✅ [SUKSES AI] Balasan AI berhasil terkirim ke ${from}\n`);

            } catch (error) {
                console.error("❌ [ERROR GROQ AI]:", error);
                await sock.sendMessage(from, { text: "Maaf, ada kendala saat memproses permintaan AI." });
            }
        }
    });
}

connectToWhatsApp();

