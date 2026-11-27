import { isRecord } from './response-validation';
import type { ModeratorPersona, VoiceProfile } from '../domain/types';
import { createHash } from 'node:crypto';

export function selectVoiceProfile(persona: ModeratorPersona, chatId: string): VoiceProfile | string | undefined {
  const active = persona.voiceProfiles?.filter(profile => profile.enabled) ?? [];
  if (!active.length) return persona.voiceName;
  // Stable pseudo-random distribution: a contact hears the same voice on successive turns.
  const sorted = active.toSorted((a,b)=>a.id.localeCompare(b.id));
  const index = createHash('sha256').update(chatId).digest().readUInt32BE(0) % sorted.length;
  return sorted[index];
}

export class VoiceCreationError extends Error {
  constructor(readonly status: number) { super('Google Cloud voice creation failed (' + status + ')'); }
}

class GeminiTtsError extends Error {
  constructor(readonly status: number) { super('Gemini TTS failed (' + status + ')'); }
}


export interface VoiceSynthesizerOptions {
  languageCode?: string;
  voiceName?: string;
  ssmlGender?: 'MALE' | 'FEMALE';
  speakingRate?: number;
  vertexOnly?: boolean;
  /** Server-side test seam; production keeps Google Cloud credentials and global fetch. */
  authProvider?: () => Promise<{ token: string; project: string }>;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
}

export class VoiceSynthesizer {
  private languageCode: string;
  private voiceName?: string;
  private ssmlGender: 'MALE' | 'FEMALE';
  private speakingRate: number;
  private readonly vertexOnly: boolean;
  private accessToken?: string;
  private tokenExpiresAt = 0;
  private project?: string;
  private readonly authProvider?: () => Promise<{ token: string; project: string }>;
  private readonly fetcher: (input: string, init?: RequestInit) => Promise<Response>;

  constructor(options: VoiceSynthesizerOptions = {}) {
    this.languageCode = options.languageCode ?? 'ar-XA';
    this.voiceName = options.voiceName ?? 'kore'; // Default to Gemini 3.8 Flash TTS 'kore'
    this.ssmlGender = options.ssmlGender ?? 'MALE';
    this.speakingRate = options.speakingRate ?? 1.0;
    this.vertexOnly = options.vertexOnly ?? process.env.GEMINI_PROVIDER === 'vertex';
    this.authProvider = options.authProvider;
    this.fetcher = options.fetcher ?? fetch;
  }

  setVoiceName(name: string) {
    this.voiceName = name;
  }

  private async getAuth(): Promise<{ token: string; project: string }> {
    if (this.authProvider) return this.authProvider();
    const now = Date.now();
    if (this.accessToken && this.project && now < this.tokenExpiresAt - 60_000) {
      return { token: this.accessToken, project: this.project };
    }

    try {
      if (!this.project) {
        const envProject = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCP_PROJECT;
        if (envProject?.trim()) {
          this.project = envProject.trim();
        } else {
          const proc = Bun.spawn(['gcloud', 'config', 'get-value', 'project'], { stdout: 'pipe', stderr:'ignore', timeout:15000, killSignal:'SIGKILL' });
          this.project = (await new Response(proc.stdout).text()).trim();
          if (await proc.exited !== 0 || this.project === '(unset)') this.project = undefined;
        }
        if (!this.project) {
          throw new Error('Google Cloud Project ID is not configured (set GOOGLE_CLOUD_PROJECT environment variable or configure gcloud)');
        }
      }

      const account = process.env.GOOGLE_CLOUD_ACCOUNT?.trim();
      const tokenProc = Bun.spawn(['gcloud', 'auth', 'print-access-token', ...(account ? ['--account',account] : [])], { stdout: 'pipe', stderr:'ignore', timeout:15000, killSignal:'SIGKILL' });
      const token = (await new Response(tokenProc.stdout).text()).trim();
      if (await tokenProc.exited !== 0 || !token) throw new Error('gcloud returned no usable access token');
      this.accessToken = token;
      this.tokenExpiresAt = Date.now() + 50 * 60 * 1000;

      return { token, project: this.project };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to retrieve gcloud credentials: ${msg}`, { cause: err });
    }
  }

  /** Creates a persistent Google Cloud voice; never retries a billable create request. */
  async createDesignedVoice(name: string, description: string, baseVoice?: string): Promise<string> {
    const { token, project } = await this.getAuth();
    const response = await this.fetcher(
      'https://aiplatform.googleapis.com/v1beta1/projects/' + encodeURIComponent(project) + '/locations/global/voices',
      {
        method:'POST', signal:AbortSignal.timeout(60000),
        headers:{'Authorization':'Bearer ' + token,'Content-Type':'application/json'},
        body:JSON.stringify({store:true,voice:{type:'VOICE_TYPE_PROMPTED',displayName:name,prompted:{
          input:description,...(baseVoice ? {baseVoice} : {})
        }}})
      }
    );
    if (!response.ok) throw new VoiceCreationError(response.status);
    const result:unknown = await response.json();
    if (!isRecord(result) || typeof result.id !== 'string' || !/^voice_[A-Za-z0-9_-]{1,154}$/.test(result.id)) {
      throw new Error('Voice creation returned no valid stored voice ID');
    }
    return result.id;
  }

  /**
   * Transcodes a WAV buffer into OGG Opus format using ffmpeg for WhatsApp Voice Notes (PTT)
   */
  private async transcodeWavToOpus(wavBuffer: Buffer): Promise<Buffer> {
    try {
      const ffmpeg = Bun.spawn(
        ['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '24k', '-application', 'voip', '-f', 'ogg', 'pipe:1'],
        {
          stdin: wavBuffer,
          stdout: 'pipe',
          stderr: 'ignore'
        }
      );

      const arrayBuf = await new Response(ffmpeg.stdout).arrayBuffer();
      const exitCode = await ffmpeg.exited;

      if (exitCode === 0 && arrayBuf.byteLength > 0) {
        return Buffer.from(arrayBuf);
      }
      throw new Error(`ffmpeg transcoding failed with exit code ${exitCode}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('⚠️ [VoiceSynthesizer] ffmpeg transcoding failed:', msg);
      throw err;
    }
  }

  /**
   * Synthesizes audio using Google Gemini 3.8 Flash TTS on the global Agent Platform endpoint
   */
  private async synthesizeWithGeminiTts(
    text: string,
    voiceName: string,
    token: string,
    project: string,
    profile?: VoiceProfile
  ): Promise<Buffer> {
    // Normalize voice name to standard Gemini voice (kore, puck, fenrir, aoede, charon)
    const strippedVoice = voiceName.replace(/^ar-XA-Chirp3-HD-/, '') || 'Kore';
    const normalizedVoice = profile ? strippedVoice : strippedVoice.charAt(0).toUpperCase() + strippedVoice.slice(1);
    const ttsModel = profile?.model || process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts';

    const url = `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${ttsModel}:generateContent`;
    const res = await this.fetcher(url, {
      method: 'POST',
      signal: AbortSignal.timeout(60000),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'x-goog-api-client': 'vertex-agent-studio-getcode/1'
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text, ...(profile?.style.trim() ? {speechMetadata:{style:profile.style.trim()}} : {}) }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { voice: normalizedVoice }
          }
        }
      })
    });

    if (!res.ok) {
      throw new GeminiTtsError(res.status);
    }

    const data: unknown = await res.json();
    const candidate: unknown = isRecord(data) && Array.isArray(data.candidates) ? data.candidates[0] : undefined;
    const content = isRecord(candidate) ? candidate.content : undefined;
    const parts: unknown[] = isRecord(content) && Array.isArray(content.parts) ? content.parts : [];
    const audio = parts
      .map((part) => isRecord(part) && isRecord(part.inlineData) ? part.inlineData.data : undefined)
      .find((value) => typeof value === 'string' && value.length > 0);
    if (typeof audio !== 'string') {
      throw new Error('gemini-3.8-flash-tts returned no audio inlineData');
    }

    const wavBuffer = Buffer.from(audio, 'base64');
    return this.transcodeWavToOpus(wavBuffer);
  }

  /**
   * Synthesizes Arabic text into native WhatsApp-compatible OGG Opus PTT audio buffer
   * Tries Gemini 3.8 Flash TTS first, and falls back gracefully to Chirp 3 HD if needed.
   */
  async synthesizeVoice(text: string, voiceNameOverride?: string | VoiceProfile): Promise<Buffer> {
    const { token, project } = await this.getAuth();

    // Clean text of emojis or markdown markers that shouldn't be pronounced literally
    const cleanedText = text
      .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
      .replace(/[*_~`#]/g, '')
      .trim();

    if (!cleanedText) {
      throw new Error('No synthesizable text after cleaning');
    }

    const profile = typeof voiceNameOverride === 'object' ? voiceNameOverride : undefined;
    const requestedVoice = (typeof voiceNameOverride === 'string' ? voiceNameOverride : profile?.voice) || this.voiceName || 'Kore';

    // 1. Primary: Try Gemini 3.8 Flash TTS
    try {
      console.log(`🎙️ [VoiceSynthesizer] Synthesizing via ${profile?.model || process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts'}...`);
      return await this.synthesizeWithGeminiTts(cleanedText, requestedVoice, token, project, profile);
    } catch (err: unknown) {
      if (this.vertexOnly || profile || (err instanceof GeminiTtsError && (err.status === 401 || err.status === 403))) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`⚠️ [VoiceSynthesizer] gemini-3.8-flash-tts attempt failed (${msg}). Falling back to Chirp3-HD...`);
    }

    // 2. Fallback: Google Cloud Chirp 3 HD
    const chirpVoice = requestedVoice.startsWith('ar-XA') ? requestedVoice : `ar-XA-Chirp3-HD-Fenrir`;
    const requestBody: Record<string, unknown> = {
      input: { text: cleanedText },
      voice: {
        languageCode: this.languageCode,
        name: chirpVoice,
        ssmlGender: this.ssmlGender
      },
      audioConfig: {
        audioEncoding: 'OGG_OPUS',
        speakingRate: this.speakingRate
      }
    };

    const response = await this.fetcher('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      signal: AbortSignal.timeout(60000),
      headers: {
        'Authorization': `Bearer ${token}`,
        'X-Goog-User-Project': project,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Google Cloud Text-to-Speech fallback failed (${response.status}): ${errText}`);
    }

    const data: unknown = await response.json();
    if (!isRecord(data) || typeof data.audioContent !== 'string' || !data.audioContent) {
      throw new Error('Google Cloud Text-to-Speech returned empty audioContent');
    }

    return Buffer.from(data.audioContent, 'base64');
  }
}
