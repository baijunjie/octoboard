import React from "react";

import { PagerButton } from "../components/controls/PagerButton";
import { RowIconGroup } from "../components/controls/RowControls";
import type { useNavigationFocus } from "./useNavigationFocus";
import type { ViewerNavigation } from "./viewerNavigation";

/** The viewer header's previous and next buttons: a missing callback of `navigation` disables its button. The refs and
 * focus callbacks are the ones `useNavigationFocus` returns, which keep focus in the dialog as a button turns disabled. */
export function NavigationPager({ navigation, previousLabel, nextLabel, previousRef, nextRef, focusNavigation, blurNavigation }: {
  navigation: ViewerNavigation;
  previousLabel: string;
  nextLabel: string;
} & Pick<ReturnType<typeof useNavigationFocus>, "previousRef" | "nextRef" | "focusNavigation" | "blurNavigation">): React.ReactElement {
  return (
    <RowIconGroup>
      <PagerButton
        ref={previousRef}
        label={previousLabel}
        direction="previous"
        isDisabled={!navigation.onPrevious}
        onPress={() => navigation.onPrevious?.()}
        onFocus={() => focusNavigation("previous")}
        onBlur={(blur) => blurNavigation("previous", blur)}
      />
      <PagerButton
        ref={nextRef}
        label={nextLabel}
        direction="next"
        isDisabled={!navigation.onNext}
        onPress={() => navigation.onNext?.()}
        onFocus={() => focusNavigation("next")}
        onBlur={(blur) => blurNavigation("next", blur)}
      />
    </RowIconGroup>
  );
}
