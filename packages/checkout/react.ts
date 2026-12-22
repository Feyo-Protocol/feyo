import { createElement, useEffect, useMemo, useState } from "react";
import type { ComponentPropsWithRef, JSX, ReactElement } from "react";
import {
  registerCheckoutPayButtonElement,
  type CheckoutPayButtonElement,
  type CheckoutPayButtonOptions,
} from "./index";

/** Props for the optional React adapter. Import this entry point only when React is already in use. */
export interface CheckoutPayButtonProps extends CheckoutPayButtonOptions {
  /** Optional CSS class applied to the custom element host. */
  className?: string;
  /** Optional stable identifier applied to the custom element host. */
  id?: string;
  /** Optional native title attribute applied to the custom element host. */
  title?: string;
}

/**
 * Thin React wrapper around `<feyo-pay-button>`. Registers the element on the client only,
 * so server rendering remains safe and the framework-free entry point never imports React.
 */
export function CheckoutPayButton(props: CheckoutPayButtonProps): ReactElement {
  const [element, setElement] = useState<CheckoutPayButtonElement | null>(null);
  const { className, id, title } = props;
  const settings = useMemo<CheckoutPayButtonOptions>(() => ({
    pageUrl: props.pageUrl,
    destination: props.destination,
    amount: props.amount,
    asset: props.asset,
    color: props.color,
    text: props.text,
    watch: props.watch,
    onPossibleMatch: props.onPossibleMatch,
    onError: props.onError,
  }), [
    props.pageUrl,
    props.destination,
    props.amount,
    props.asset,
    props.color,
    props.text,
    props.watch,
    props.onPossibleMatch,
    props.onError,
  ]);

  useEffect(() => {
    registerCheckoutPayButtonElement();
    element?.configure(settings);
  }, [element, settings]);

  return createElement("feyo-pay-button" as keyof JSX.IntrinsicElements, {
    ref: setElement,
    className,
    id,
    title,
  } as ComponentPropsWithRef<"div">);
}
