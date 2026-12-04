/**
 * Voice: dictate a question (Web Speech recognition, Chrome/Edge/Safari) and have a
 * memo read aloud (speech synthesis, every modern browser). Both degrade to nothing
 * where the browser has no support.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { voice, useVoice } from '../components/audio/engine'
import { readAloud } from '../components/audio/room'

const Recognition: any =
  typeof window !== 'undefined' ? (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition : null

export const canDictate = !!Recognition
export const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window

/** Live dictation into a text value. `onText` receives the full text so far. */
export function useDictation(onText: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const rec = useRef<any>(null)
  const base = useRef('')

  const stop = useCallback(() => {
    rec.current?.stop()
    setListening(false)
  }, [])

  const start = useCallback(
    (current: string) => {
      if (!Recognition) return
      rec.current?.abort()
      const r = new Recognition()
      r.lang = 'en-US'
      r.continuous = true
      r.interimResults = true
      base.current = current ? current.replace(/\s*$/, ' ') : ''
      r.onresult = (e: any) => {
        let text = ''
        for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript
        onText((base.current + text).replace(/\s+/g, ' ').trimStart())
      }
      r.onend = () => setListening(false)
      r.onerror = () => setListening(false)
      rec.current = r
      r.start()
      setListening(true)
    },
    [onText],
  )

  useEffect(() => () => rec.current?.abort(), [])
  return { listening, start, stop, supported: canDictate }
}

/** Markdown → something a voice can read: no tables, pipes, hashes or asterisks. */
export function speakable(md: string): string {
  return md
    .replace(/^\|?\s*:?-{2,}.*$/gm, '')
    .replace(/^\|(.+)\|$/gm, (_, row: string) => row.split('|').map((c) => c.trim()).filter(Boolean).join('. ') + '.')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`>#]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** Read a document aloud in the Chief of Staff's voice; one voice at a time across the app. */
export function useSpeech(id: string) {
  const s = useVoice()
  const speak = useCallback((markdown: string) => readAloud(markdown, id), [id])
  const stop = useCallback(() => voice.stop(id), [id])
  return { speaking: s.group === id && (s.playing || s.queue.length > 0), speak, stop, supported: true }
}
