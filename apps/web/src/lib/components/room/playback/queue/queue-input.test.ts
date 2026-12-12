import { expect, test } from "bun:test";
import { mediaLink } from "./queue-input";

test("pasted links stay on the media path, including signed URLs and unsupported schemes", () => {
  const signed = "https://example.org/song?v=1&signature=a%2Bb#start";
  expect(mediaLink(`  ${signed}  `)).toBe(signed);
  expect(mediaLink(`Listen at ${signed}`)).toBe(`Listen at ${signed}`);
  expect(mediaLink("http://localhost:5555/video")).toBe("http://localhost:5555/video");
  expect(mediaLink("youtu.be/partyroom-a")).toBe("https://youtu.be/partyroom-a");
  expect(mediaLink("//example.org/video")).toBe("https://example.org/video");
  expect(mediaLink("ftp://example.org/private")).toBe("ftp://example.org/private");
});

test("song and artist names remain search queries", () => {
  for (const query of ["Adele", "AC/DC", "will.i.am", "R.E.M.", "Beyoncé: Halo", "こんにちは"]) {
    expect(mediaLink(query)).toBeNull();
  }
});
