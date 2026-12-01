import sys, json
from faster_whisper import WhisperModel
m = WhisperModel("small", device="cpu", compute_type="int8")
prompt = "El desempleo en Chile está desatado y buscar pega ya es suficientemente difícil. Agente de IA, WhatsApp, Chamba."
segs, info = m.transcribe(sys.argv[1], language="es", word_timestamps=True, initial_prompt=prompt, vad_filter=False, beam_size=5)
words = []
for s in segs:
    print(f"[{s.start:6.2f} {s.end:6.2f}] {s.text}")
    for w in s.words:
        words.append({"w": w.word.strip(), "s": round(w.start, 2), "e": round(w.end, 2), "p": round(w.probability, 2)})
json.dump(words, open(sys.argv[2], "w"), ensure_ascii=False, indent=0)
