import type { Metadata } from "next";
import { PracticeExperience } from "./PracticeExperience";

export const metadata: Metadata = {
  title: "Payment practice",
  description: "Practice the draft, review, sign, submit and verify steps in a clearly labeled offline simulation.",
  alternates: { canonical: "/learn/practice" },
};

export default function PracticePage() {
  return <PracticeExperience />;
}
