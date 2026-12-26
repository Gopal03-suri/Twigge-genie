import { describe, expect, it } from "vitest";
import {
  canConfirmPreviewByVoice,
  extractFinalAssistantText,
  getSpeechRecognitionConstructor,
  hasSpeechSynthesis,
  isExactSpokenYes,
  type BrowserSpeechRecognition,
} from "@/lib/voice";

describe("voice helpers", () => {
  it("detects Web Speech API support and hides gracefully when missing", () => {
    expect(getSpeechRecognitionConstructor(undefined)).toBeNull();
    expect(getSpeechRecognitionConstructor({})).toBeNull();
    expect(hasSpeechSynthesis(undefined)).toBe(false);
    expect(hasSpeechSynthesis({})).toBe(false);

    class FakeRecognition implements Partial<BrowserSpeechRecognition> {}
    expect(
      getSpeechRecognitionConstructor({
        webkitSpeechRecognition:
          FakeRecognition as unknown as new () => BrowserSpeechRecognition,
      })
    ).toBe(FakeRecognition);
    expect(
      hasSpeechSynthesis({
        speechSynthesis: {
          speak: () => {},
          cancel: () => {},
        },
      })
    ).toBe(true);
  });

  it("accepts only exact yes words and rejects noise or extra words", () => {
    for (const phrase of [
      "yes",
      "Yes!",
      "YES.",
      "ok",
      "haan",
      "ha",
      "theek hai",
      "kar do",
      "order kar do",
    ]) {
      expect(isExactSpokenYes(phrase), `expected "${phrase}" to pass`).toBe(true);
    }

    for (const phrase of [
      "",
      "   ",
      "oh yes",
      "yes maybe",
      "yes please wait",
      "yes, make it two",
      "no",
      "nahi",
      "mat karo",
      "ruko",
      "background tv yes",
    ]) {
      expect(isExactSpokenYes(phrase), `expected "${phrase}" to fail`).toBe(false);
    }
  });

  it("allows spoken confirmation only when preview is shown and transcript is exactly yes", () => {
    expect(
      canConfirmPreviewByVoice({ transcript: "yes", hasActivePreview: false })
    ).toBe(false);
    expect(
      canConfirmPreviewByVoice({ transcript: "haan", hasActivePreview: false })
    ).toBe(false);
    expect(
      canConfirmPreviewByVoice({
        transcript: "yes maybe",
        hasActivePreview: true,
      })
    ).toBe(false);
    expect(
      canConfirmPreviewByVoice({ transcript: "yes", hasActivePreview: true })
    ).toBe(true);
    expect(
      canConfirmPreviewByVoice({
        transcript: "theek hai!",
        hasActivePreview: true,
      })
    ).toBe(true);
  });

  it("extracts only final assistant text parts and never tool traces", () => {
    const text = extractFinalAssistantText([
      {
        type: "data-toolTrace",
        text: "search_restaurants internal trace",
      },
      { type: "reasoning", text: "hidden thought" },
      { type: "text", text: "Total ₹250." },
      { type: "text", text: "Shall I place it?" },
    ]);
    expect(text).toBe("Total ₹250. Shall I place it?");
  });
});
