#!/usr/bin/env python3
"""Read-only OKX Demo endpoint probe. Never submits, modifies, or cancels orders."""
import re
import demo_execution
from demo_execution import DemoAPIError, OKXDemoClient

ENDPOINTS = (
    ("Global", "https://openapi.okx.com"),
    ("US/AU", "https://us.okx.com"),
    ("EEA", "https://eea.okx.com"),
)

def main():
    client = OKXDemoClient()
    failures = []
    for region, base_url in ENDPOINTS:
        demo_execution.BASE_URL = base_url
        try:
            balance = client.get_usdt_balance()
        except DemoAPIError as exc:
            message = str(exc)
            match = re.search(r'code["\s:]+(\d{5})', message)
            code = match.group(1) if match else "NETWORK_OR_HTTP_ERROR"
            failures.append((region, code))
            print(f"{region}: authentication not accepted ({code}); continuing read-only endpoint check.")
            continue
        print(f"OKX Demo endpoint authenticated: {region} ({base_url})")
        print(f"USDT available balance: {balance['availBal']}")
        print("Read-only validation passed. No order was submitted.")
        return 0
    print("No regional endpoint accepted the configured Demo API credentials.")
    print("Failure summary: " + ", ".join(f"{region}={code}" for region, code in failures))
    print("Check that the API key is active, created under Demo Trading, and that all three Actions secrets belong to the same key.")
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
