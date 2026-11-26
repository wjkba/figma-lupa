import { describe, expect, it } from "vitest";
import { phoenixComponents, reactComponents } from "../src/tools/code-components";

describe("component props from source", () => {
  it("reads cva variants and their defaults, per component", () => {
    const src = `import { cva } from 'class-variance-authority'
const buttonVariants = cva(
  "inline-flex [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground',
        outline: "border bg-card [&_svg:not([class*='size-'])]:size-3",
        'ghost-muted': 'hover:bg-accent',
      },
      size: { default: 'h-9 px-4', sm: 'h-8', 'icon-sm': 'size-8' },
      block: { true: 'w-full', false: '' },
    },
    defaultVariants: { variant: 'default', size: 'sm' },
  },
)
function Button({ variant = 'default', size, ...props }) {
  return <button className={buttonVariants({ variant, size })} {...props} />
}
function ButtonGroup(props) { return <div {...props} /> }
function helper() {}
export { Button, ButtonGroup, buttonVariants }`;
    expect(reactComponents(src)).toEqual([
      { name: "Button", api: '<Button variant="default*|outline|ghost-muted" size="default|sm*|icon-sm" block>' },
      { name: "ButtonGroup", api: "<ButtonGroup>" },
    ]);
  });

  it("reads string-union props of a file's only component", () => {
    const src = `type Props = { tone?: "neutral" | "danger"; label: string };
export const Badge = ({ tone = "neutral", label }: Props) => <span>{label}</span>;`;
    expect(reactComponents(src)).toEqual([{ name: "Badge", api: '<Badge tone="neutral|danger">' }]);
  });

  it("reads Phoenix attrs, value lists from module attributes, and slots", () => {
    const src = `defmodule AppWeb.CoreComponents do
  use Phoenix.Component
  @tones ~w(neutral danger)
  @colors %{sales: "teal", cost: "rust"}

  attr :variant, :string,
    default: "primary",
    values: [
      "primary",
      "ghost"
    ],
    doc: "Look."
  attr :size, :string, values: ~w(big small), default: "big"
  attr :tone, :string, values: @tones, default: "neutral"
  attr :color, :atom, values: Map.keys(@colors)
  attr :disabled, :boolean, default: false
  attr :rest, :global
  slot :inner_block, required: true
  slot :actions
  def button(%{as: "a"} = assigns), do: ~H""
  def button(assigns), do: ~H""

  defp helper(x), do: x

  attr :rows, :list, required: true
  def table(assigns), do: ~H""
end`;
    expect(phoenixComponents(src)).toEqual([
      { name: "button", api: '<.button variant="primary*|ghost" size="big*|small" tone="neutral*|danger" color="sales|cost" disabled> <:actions>' },
      { name: "table", api: "<.table>" },
    ]);
  });
});
