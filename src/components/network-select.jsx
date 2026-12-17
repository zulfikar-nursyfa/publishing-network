import { cn, inputClass } from "./ui";

export function NetworkSelect({ options, className, ...props }) {
  return (
    <select name="network" aria-label="Network" className={cn(inputClass, "sm:max-w-56", className)} {...props}>
      {options.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}
