//go:build darwin && !nogui

package desktop

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation
#import <Foundation/Foundation.h>
#include <stdlib.h>
#include <string.h>

static char *sciStationPreferredSystemLanguage(void) {
	@autoreleasepool {
		NSString *language = NSLocale.preferredLanguages.firstObject;
		return language == nil ? NULL : strdup(language.UTF8String);
	}
}
*/
import "C"

import (
	"unsafe"
)

func preferredSystemLanguage() string {
	value := C.sciStationPreferredSystemLanguage()
	if value == nil {
		return "en"
	}
	defer C.free(unsafe.Pointer(value))
	return C.GoString(value)
}
