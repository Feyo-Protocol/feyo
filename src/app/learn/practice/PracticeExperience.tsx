"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import styles from "./practice.module.css";

const steps = ["Draft", "Review", "Sign", "Submit", "Verify"] as const;

const lessons = [
  {
    title: "What does a transaction hash tell you?",
    options: [
      "It identifies a transaction to look up, but is not proof that the expected payment settled.",
      "It proves the recipient received the exact amount.",
      "It is a wallet password that authorizes a payment.",
    ],
    answer: 0,
    explanation: "Check independent ledger evidence and match the source, destination, asset and exact amount.",
  },
  {
    title: "What should you check about a recipient?",
    options: [
      "Only the first and last characters of the address.",
      "The full intended destination and the destination shown in independently retrieved payment evidence.",
      "Whether the address looks similar to a previous recipient.",
    ],
    answer: 1,
    explanation: "Compare the complete destination. Similar-looking addresses are not interchangeable.",
  },
  {
    title: "Two assets have the same code. Are they the same asset?",
    options: [
      "Yes. The code alone defines an issued asset.",
      "Only if both use the same number of decimal places.",
      "No. Check the issuer as well as the asset code.",
    ],
    answer: 2,
    explanation: "An issued asset is identified by its code and issuer together.",
  },
  {
    title: "A submission response is uncertain. What should you do?",
    options: [
      "Immediately create and submit a second payment.",
      "Check the original transaction hash and wait for independent evidence; do not pay twice.",
      "Treat the payment as failed without checking.",
    ],
    answer: 1,
    explanation: "An uncertain response does not prove success or failure. Resolve the original attempt before taking another action.",
  },
] as const;

type SubmissionOutcome = "accepted" | "uncertain";

export function PracticeExperience() {
  const [step, setStep] = useState(0);
  const [recipient, setRecipient] = useState("GFAKE-PRACTICE-ONLY-NOT-A-REAL-ADDRESS");
  const [amount, setAmount] = useState("10.00");
  const [outcome, setOutcome] = useState<SubmissionOutcome | null>(null);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [checked, setChecked] = useState<Record<number, boolean>>({});

  function continueFromDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStep(1);
  }

  function checkLesson(index: number) {
    setChecked((current) => ({ ...current, [index]: true }));
  }

  return (
    <main className={styles.main}>
      <nav className={styles.backLinks} aria-label="Practice navigation">
        <Link href="/">Feyo home</Link>
        <Link href="/docs/getting-started">Testnet walkthrough</Link>
      </nav>
      <header className={styles.intro}>
        <p className={styles.eyebrow}>Feyo learning · no wallet or network needed</p>
        <h1>Practice a payment before using a wallet</h1>
        <p>
          Walk through a pretend Stellar payment, then answer four short questions.
          All details and outcomes on this page are examples, not real payment data.
        </p>
      </header>

      <aside className={styles.simulationNotice} aria-label="Practice-only simulation notice">
        <strong>Practice simulation only.</strong> Nothing here connects to a wallet or ledger,
        signs or sends a transaction, or saves a payment attempt.
      </aside>

      <nav className={styles.stepNav} aria-label="Practice steps">
        <ol>
          {steps.map((label, index) => (
            <li key={label} aria-current={step === index ? "step" : undefined}>
              <span className={styles.stepNumber} aria-hidden="true">{index + 1}</span>
              <span>{label}</span>
            </li>
          ))}
        </ol>
      </nav>

      <section className={styles.panel} aria-labelledby="stage-title">
        {step === 0 && (
          <>
            <p className={styles.stageLabel}>Step 1 of 5 · Draft</p>
            <h2 id="stage-title">Prepare a pretend payment</h2>
            <p>These fields are for practice only. The sample address is deliberately not a real Stellar address.</p>
            <form className={styles.form} onSubmit={continueFromDraft}>
              <label htmlFor="practice-recipient">Recipient address</label>
              <input
                autoComplete="off"
                aria-describedby="practice-recipient-hint"
                id="practice-recipient"
                name="recipient"
                onChange={(event) => setRecipient(event.target.value)}
                required
                value={recipient}
              />
              <p className={styles.fieldHint} id="practice-recipient-hint">Fake sample address · not validated or sent</p>

              <label htmlFor="practice-amount">Exact amount (pretend XLM)</label>
              <input
                autoComplete="off"
                id="practice-amount"
                inputMode="decimal"
                name="amount"
                onChange={(event) => setAmount(event.target.value)}
                required
                value={amount}
              />
              <button className={styles.primaryButton} type="submit">Continue to review</button>
            </form>
          </>
        )}

        {step === 1 && (
          <>
            <p className={styles.stageLabel}>Step 2 of 5 · Review</p>
            <h2 id="stage-title">Review the pretend payment</h2>
            <p className={styles.status}>Draft · practice only · nothing has been signed</p>
            <dl className={styles.details}>
              <div><dt>Network</dt><dd>Fictional Testnet example</dd></div>
              <div><dt>Recipient</dt><dd className={styles.breakText}>{recipient}</dd></div>
              <div><dt>Asset</dt><dd>Native XLM · pretend</dd></div>
              <div><dt>Amount</dt><dd>{amount} XLM · pretend</dd></div>
            </dl>
            <div className={styles.actions}>
              <button className={styles.secondaryButton} onClick={() => setStep(0)} type="button">Back to draft</button>
              <button className={styles.primaryButton} onClick={() => setStep(2)} type="button">Approve with pretend wallet</button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <p className={styles.stageLabel}>Step 3 of 5 · Sign</p>
            <h2 id="stage-title">A pretend wallet approves the example</h2>
            <p className={styles.status}>Practice signature · no key or wallet was used</p>
            <p>This changes only the lesson on this screen. A real signature authorizes an exact transaction but does not submit it.</p>
            <button className={styles.primaryButton} onClick={() => setStep(3)} type="button">Continue to simulated submission</button>
          </>
        )}

        {step === 3 && (
          <>
            <p className={styles.stageLabel}>Step 4 of 5 · Submit</p>
            <h2 id="stage-title">Choose a pretend submission outcome</h2>
            <p>A real submission response alone is not proof of settlement. In this simulation, choose which result to explore.</p>
            <div className={styles.actions}>
              <button
                className={styles.primaryButton}
                onClick={() => { setOutcome("accepted"); setStep(4); }}
                type="button"
              >
                Simulate an accepted response
              </button>
              <button
                className={styles.secondaryButton}
                onClick={() => { setOutcome("uncertain"); setStep(4); }}
                type="button"
              >
                Simulate an uncertain response
              </button>
            </div>
          </>
        )}

        {step === 4 && outcome === "uncertain" && (
          <>
            <p className={styles.stageLabel}>Step 5 of 5 · Verify</p>
            <h2 id="stage-title">The result is uncertain</h2>
            <p className={styles.uncertainStatus} role="status">Uncertain · practice only</p>
            <p>The pretend response did not tell us whether the transaction reached the ledger. Do not create another payment.</p>
            <dl className={styles.details}>
              <div><dt>Original practice hash</dt><dd className={styles.breakText}>PRACTICE-HASH-NOT-A-REAL-TRANSACTION</dd></div>
              <div><dt>Next step</dt><dd>Check this same hash for independent ledger evidence.</dd></div>
            </dl>
            <p className={styles.takeaway}>Do not pay twice to resolve an uncertain result. Check the original attempt first.</p>
          </>
        )}

        {step === 4 && outcome === "accepted" && (
          <>
            <p className={styles.stageLabel}>Step 5 of 5 · Verify</p>
            <h2 id="stage-title">The pretend ledger matches</h2>
            <p className={styles.verifiedStatus} role="status">Practice verified · simulated ledger only</p>
            <p>This example pretends that the transaction hash, source, destination, asset and exact amount match. A real payment needs independently retrieved ledger evidence for every expected detail.</p>
            <dl className={styles.details}>
              <div><dt>Practice hash</dt><dd className={styles.breakText}>PRACTICE-HASH-NOT-A-REAL-TRANSACTION</dd></div>
              <div><dt>Asset and amount</dt><dd>Native XLM · pretend · {amount} XLM</dd></div>
            </dl>
          </>
        )}
      </section>

      <section className={styles.lessons} aria-labelledby="lessons-title">
        <div className={styles.lessonsIntro}>
          <p className={styles.eyebrow}>Four quick lessons</p>
          <h2 id="lessons-title">Check what you learned</h2>
          <p>Choose one answer in each lesson, then check it. You can change an answer and try again.</p>
        </div>
        {lessons.map((lesson, index) => {
          const wasChecked = checked[index] === true;
          const isCorrect = answers[index] === lesson.answer;
          return (
            <fieldset className={styles.lesson} key={lesson.title}>
              <legend>{index + 1}. {lesson.title}</legend>
              <div className={styles.options}>
                {lesson.options.map((option, optionIndex) => {
                  const id = `practice-lesson-${index}-answer-${optionIndex}`;
                  return (
                    <label className={styles.option} htmlFor={id} key={option}>
                      <input
                        checked={answers[index] === optionIndex}
                        id={id}
                        name={`practice-lesson-${index}`}
                        onChange={() => {
                          setAnswers((current) => ({ ...current, [index]: optionIndex }));
                          setChecked((current) => ({ ...current, [index]: false }));
                        }}
                        type="radio"
                      />
                      <span>{option}</span>
                    </label>
                  );
                })}
              </div>
              <button
                className={styles.secondaryButton}
                disabled={answers[index] === undefined}
                onClick={() => checkLesson(index)}
                type="button"
              >
                Check answer
              </button>
              {wasChecked && (
                <p className={isCorrect ? styles.verifiedStatus : styles.uncertainStatus} role="status">
                  {isCorrect ? "Correct. " : "Not quite. "}{lesson.explanation}
                </p>
              )}
            </fieldset>
          );
        })}
      </section>
      <p className={styles.footerNote}>This practice page uses only in-memory example data. It does not access wallet, Stellar network, or browser storage APIs.</p>
    </main>
  );
}
