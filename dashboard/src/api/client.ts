import { endpointsCore } from "./endpointsCore";
import { endpointsDomain } from "./endpointsDomain";

export * from "./houseTypes";
export * from "./typesCore";
export * from "./typesDomain";
export * from "./typesExtended";
export { SentinelApiError, setCsrfToken } from "./http";
export { sentinelQueries } from "./queries";

export const api = {
    ...endpointsCore,
    ...endpointsDomain,
};
