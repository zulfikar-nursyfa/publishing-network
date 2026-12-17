import { networkOptions } from "@/lib/network-filter";
import { ListForm } from "./list-form";
import { NetworkSelect } from "./network-select";

export function NetworkFilter({ path, networks, network, children }) {
  return (
    <ListForm path={path} key={network} className="w-full sm:w-56">
      {children}
      <NetworkSelect options={networkOptions(networks, network)} defaultValue={network} />
    </ListForm>
  );
}
