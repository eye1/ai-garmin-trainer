import { NextResponse } from "next/server";
import {
  dataUpgradeNotice,
  dismissDataUpgradeNotice,
} from "@/lib/local-data/composition";
import { localFailureResponse } from "../local-failure";

export async function GET() {
  try {
    return NextResponse.json({ notice: dataUpgradeNotice() });
  } catch (error) {
    return localFailureResponse("Read data upgrade notice", error, 500);
  }
}

export async function DELETE() {
  try {
    dismissDataUpgradeNotice();
    return NextResponse.json({ notice: null });
  } catch (error) {
    return localFailureResponse("Dismiss data upgrade notice", error, 500);
  }
}
