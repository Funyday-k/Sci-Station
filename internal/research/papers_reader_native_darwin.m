// go:build darwin && cgo
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <PDFKit/PDFKit.h>
#import <Vision/Vision.h>
#include <limits.h>
#include <string.h>

static NSData *jsonData(id object) {
    return [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
}

// Walk only local destinations. An outline can be cyclic, very deep, or
// contain actions such as external URLs that the reader must never run.
static void appendOutline(PDFDocument *doc, PDFOutline *parent, NSUInteger depth,
                          NSHashTable *visited, NSMutableArray *entries, NSUInteger *remaining) {
    if (!parent || depth >= 12 || !*remaining || [visited containsObject:parent])
        return;
    [visited addObject:parent];
    NSUInteger children = parent.numberOfChildren;
    for (NSUInteger i = 0; i < children && *remaining; ++i) {
        --*remaining;
        PDFOutline *child = [parent childAtIndex:i];
        if (!child || [visited containsObject:child])
            continue;
        PDFDestination *destination = child.destination;
        if (!destination && [child.action isKindOfClass:[PDFActionGoTo class]])
            destination = ((PDFActionGoTo *)child.action).destination;
        NSUInteger page = destination.page ? [doc indexForPage:destination.page] : NSNotFound;
        NSString *title = [child.label stringByTrimmingCharactersInSet:
                                           NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (title.length > 256)
            title = [title substringToIndex:[title rangeOfComposedCharacterSequenceAtIndex:255].location];
        if (title.length && page < doc.pageCount)
            [entries addObject:@{@"title" : title, @"page" : @(page + 1), @"depth" : @(depth)}];
        appendOutline(doc, child, depth + 1, visited, entries, remaining);
    }
}

static NSData *readerInfo(PDFDocument *doc) {
    NSDictionary *basic = @{@"pages" : @(doc.pageCount)};
    @try {
        NSMutableArray *entries = [NSMutableArray array];
        NSHashTable *visited = [NSHashTable hashTableWithOptions:NSPointerFunctionsObjectPointerPersonality];
        NSUInteger remaining = 512;
        appendOutline(doc, doc.outlineRoot, 0, visited, entries, &remaining);
        if (entries.count)
            return jsonData(@{@"pages" : @(doc.pageCount), @"outline" : entries}) ?: jsonData(basic);
    } @catch (NSException *exception) {
        // An invalid optional bookmark must not prevent reading the pages.
    }
    return jsonData(basic);
}

// Use the very same PDF-to-display transform for raster and all text geometry.
// Display coordinates have top-left origin and include the PDF crop/rotation.
static NSDictionary *normalizedBounds(CGRect rect, CGAffineTransform transform, CGSize size) {
    CGRect bounded =
        CGRectIntersection(CGRectApplyAffineTransform(rect, transform), (CGRect){CGPointZero, size});
    if (CGRectIsEmpty(bounded) || CGRectIsNull(bounded))
        return nil;
    return @{
        @"x" : @(CGRectGetMinX(bounded) / size.width),
        @"y" : @(1 - CGRectGetMaxY(bounded) / size.height),
        @"width" : @(bounded.size.width / size.width),
        @"height" : @(bounded.size.height / size.height)
    };
}

// Each run stores its exclusive UTF-16 end within the word and the same
// normalized display bounds used for the page image. Keep composed characters
// and shared ligature boxes together. Missing glyph geometry falls back to
// the word layer without losing the rest of the page.
static NSArray *wordGlyphs(PDFPage *page, NSString *text, NSRange word,
                           CGAffineTransform transform, CGSize display) {
    NSMutableArray *runs = [NSMutableArray array];
    NSDictionary *previous = nil;
    for (NSUInteger i = word.location; i < NSMaxRange(word);) {
        NSRange cluster = [text rangeOfComposedCharacterSequenceAtIndex:i];
        if (cluster.location != i || !cluster.length || NSMaxRange(cluster) > NSMaxRange(word))
            return nil;
        // PDFKit's character index can diverge from page.string after a line
        // break. Use the same UTF-16 ranges as the enclosing word and quote.
        PDFSelection *selection = [page selectionForRange:cluster];
        if (!selection)
            return nil;
        NSDictionary *box = normalizedBounds([selection boundsForPage:page], transform, display);
        if (!box)
            return nil;
        if ([previous isEqual:box])
            [runs removeLastObject];
        previous = box;
        i = NSMaxRange(cluster);
        [runs addObject:@[ @(i - word.location), box[@"x"], box[@"y"], box[@"width"], box[@"height"] ]];
    }
    return runs.count ? runs : nil;
}

static NSData *rasterPage(CGPDFPageRef page, CGSize display) {
    CGFloat factor = MIN(1920.0 / display.width, 2500.0 / display.height);
    size_t w = MAX(1, (size_t)llround(display.width * factor));
    size_t h = MAX(1, (size_t)llround(display.height * factor));
    CGRect target = CGRectMake(0, 0, w, h);
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx =
        CGBitmapContextCreate(NULL, w, h, 8, w * 4, rgb, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(rgb);
    if (!ctx)
        return nil;
    CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
    CGContextFillRect(ctx, target);
    CGContextScaleCTM(ctx, w / display.width, h / display.height);
    CGContextConcatCTM(
        ctx, CGPDFPageGetDrawingTransform(page, kCGPDFCropBox, (CGRect){CGPointZero, display}, 0, true));
    CGContextDrawPDFPage(ctx, page);
    CGImageRef im = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if (!im)
        return nil;
    NSMutableData *out = [NSMutableData data];
    CGImageDestinationRef dest =
        CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out, CFSTR("public.png"), 1, NULL);
    BOOL ok = NO;
    if (dest) {
        CGImageDestinationAddImage(dest, im, NULL);
        ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
    }
    CGImageRelease(im);
    return ok ? out : nil;
}

static NSData *ocrPage(CGPDFPageRef page, CGSize size, int index, NSString *label) {
    NSData *raster = rasterPage(page, size);
    if (!raster)
        return nil;
    VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
    request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    request.usesLanguageCorrection = YES;
    request.recognitionLanguages = @[ @"zh-Hans", @"zh-Hant", @"en-US" ];
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:raster options:@{}];
    NSError *error = nil;
    if (![handler performRequests:@[ request ] error:&error])
        return nil;
    NSMutableString *body = [NSMutableString string];
    NSMutableArray *words = [NSMutableArray array];
    NSRegularExpression *token = [NSRegularExpression regularExpressionWithPattern:@"\\S+"
                                                                           options:0
                                                                             error:nil];
    for (VNRecognizedTextObservation *item in request.results) {
        VNRecognizedText *candidate = [item topCandidates:1].firstObject;
        NSString *line = candidate.string;
        if (!line.length)
            continue;
        if (body.length)
            [body appendString:@"\n"];
        NSUInteger offset = body.length;
        [body appendString:line];
        [token enumerateMatchesInString:line
                                options:0
                                  range:NSMakeRange(0, line.length)
                             usingBlock:^(NSTextCheckingResult *match, NSMatchingFlags flags, BOOL *stop) {
                               NSRange r = match.range;
                               VNRectangleObservation *location = [candidate boundingBoxForRange:r error:nil];
                               CGRect b = location ? location.boundingBox : item.boundingBox;
                               NSDictionary *box = @{
                                   @"x" : @(b.origin.x),
                                   @"y" : @(1 - CGRectGetMaxY(b)),
                                   @"width" : @(b.size.width),
                                   @"height" : @(b.size.height)
                               };
                               [words addObject:@{
                                   @"text" : [line substringWithRange:r],
                                   @"start" : @(offset + r.location),
                                   @"end" : @(offset + NSMaxRange(r)),
                                   @"box" : box
                               }];
                             }];
    }
    return jsonData(@{
        @"page" : @(index),
        @"label" : label ?: @"",
        @"width" : @(size.width),
        @"height" : @(size.height),
        @"words" : words,
        @"text" : body,
        @"ocr" : @YES
    });
}

static NSData *findPages(PDFDocument *doc, NSString *query) {
    NSMutableArray *items = [NSMutableArray array];
    BOOL limited = NO;
    for (NSUInteger i = 0; i < doc.pageCount; i++) {
        @autoreleasepool {
            NSString *s = [doc pageAtIndex:i].string;
            if (!s.length)
                continue;
            NSUInteger pos = 0;
            while (pos < s.length) {
                NSRange hit = [s rangeOfString:query
                                       options:NSCaseInsensitiveSearch | NSDiacriticInsensitiveSearch
                                         range:NSMakeRange(pos, s.length - pos)];
                if (hit.location == NSNotFound)
                    break;
                if (items.count == 120) {
                    limited = YES;
                    break;
                }
                NSUInteger start = hit.location > 35 ? hit.location - 35 : 0;
                NSUInteger end = MIN(s.length, NSMaxRange(hit) + 50);
                NSString *snippet = [s
                    substringWithRange:[s rangeOfComposedCharacterSequencesForRange:NSMakeRange(
                                                                                        start, end - start)]];
                NSString *prefix = [[[s substringToIndex:hit.location]
                    stringByReplacingOccurrencesOfString:@"\r\n" withString:@"\n"]
                    stringByReplacingOccurrencesOfString:@"\r" withString:@"\n"];
                [items addObject:@{
                    @"offset" : @([prefix lengthOfBytesUsingEncoding:NSUTF32LittleEndianStringEncoding] / 4),
                    @"page" : @(i + 1),
                    @"start" : @(hit.location),
                    @"end" : @(NSMaxRange(hit)),
                    @"text" : snippet
                }];
                pos = NSMaxRange(hit);
            }
        }
        if (limited)
            break;
    }
    return jsonData(@{@"items" : items, @"limited" : @(limited)});
}

static NSData *importMetadata(PDFDocument *doc) {
    NSDictionary *attributes = doc.documentAttributes;
    NSString *title = attributes[PDFDocumentTitleAttribute];
    NSString *author = attributes[PDFDocumentAuthorAttribute];
    NSString *firstPage = [doc pageAtIndex:0].string ?: @"";
    if (firstPage.length > 16000)
        firstPage = [firstPage substringWithRange:[firstPage rangeOfComposedCharacterSequencesForRange:NSMakeRange(0, 16000)]];
    return jsonData(@{
        @"title" : [title isKindOfClass:NSString.class] ? title : @"",
        @"author" : [author isKindOfClass:NSString.class] ? author : @"",
        @"first_page" : firstPage
    });
}

void *sci_reader_page(const char *path, const void *pdf, size_t pdf_length, const char *operation,
                      int page, const char *query, int *length, int *is_error) {
    @autoreleasepool {
        @try {
            PDFDocument *doc = pdf_length ? [[PDFDocument alloc] initWithData:[NSData dataWithBytes:pdf length:pdf_length]]
                : [[PDFDocument alloc] initWithURL:[NSURL fileURLWithPath:[NSString stringWithUTF8String:path]]];
            NSString *op = [NSString stringWithUTF8String:operation];
            NSData *data = nil;
            NSString *issue = nil;
            if (!doc || doc.isLocked || doc.pageCount == 0 || ![doc pageAtIndex:0].pageRef)
                issue = @"无法访问 PDF 页面，文件可能损坏或已加密。";
            else if ([op isEqualToString:@"info"])
                data = readerInfo(doc);
            else if ([op isEqualToString:@"import-metadata"])
                data = importMetadata(doc);
            else if ([op isEqualToString:@"search"])
                data = findPages(doc, [NSString stringWithUTF8String:query]);
            else if (page < 1 || (NSUInteger)page > doc.pageCount)
                issue = @"页码超出文档范围。";
            else if ([op isEqualToString:@"text"])
                data = jsonData(@{@"text" : [doc pageAtIndex:page - 1].string ?: @""});
            else {
                PDFPage *p = [doc pageAtIndex:page - 1];
                CGPDFPageRef pg = p.pageRef;
                if (!pg)
                    return NULL;
                CGRect crop = CGPDFPageGetBoxRect(pg, kCGPDFCropBox);
                int rot = ((CGPDFPageGetRotationAngle(pg) % 360) + 360) % 360;
                CGSize size =
                    (rot == 90 || rot == 270) ? CGSizeMake(crop.size.height, crop.size.width) : crop.size;
                if (!isfinite(size.width) || !isfinite(size.height) || size.width <= 0 || size.height <= 0)
                    return NULL;
                if ([op isEqualToString:@"image"])
                    data = rasterPage(pg, size);
                else if ([op isEqualToString:@"ocr"])
                    data = ocrPage(pg, size, page, p.label);
                else {
                    CGAffineTransform t =
                        CGPDFPageGetDrawingTransform(pg, kCGPDFCropBox, (CGRect){CGPointZero, size}, 0, true);
                    NSString *body = p.string ?: @"";
                    NSMutableArray *words = [NSMutableArray array];
                    // Bound the extra geometry on exceptionally dense pages.
                    __block NSUInteger glyphBudget = 12000;
                    NSRegularExpression *token = [NSRegularExpression regularExpressionWithPattern:@"\\S+"
                                                                                           options:0
                                                                                             error:nil];
                    [token enumerateMatchesInString:body
                                            options:0
                                              range:NSMakeRange(0, body.length)
                                         usingBlock:^(NSTextCheckingResult *match, NSMatchingFlags flags,
                                                      BOOL *stop) {
                                           if (words.count >= 12000) {
                                               *stop = YES;
                                               return;
                                           }
                                           NSRange r = match.range;
                                           PDFSelection *selection = [p selectionForRange:r];
                                           if (!selection)
                                               return;
                                           NSDictionary *box =
                                               normalizedBounds([selection boundsForPage:p], t, size);
                                           if (box) {
                                               NSMutableDictionary *word = [@{
                                                   @"text" : [body substringWithRange:r],
                                                   @"start" : @(r.location),
                                                   @"end" : @(NSMaxRange(r)),
                                                   @"box" : box
                                               } mutableCopy];
                                               if (r.length > 1 && r.length <= glyphBudget) {
                                                   glyphBudget -= r.length;
                                                   @try {
                                                       word[@"glyphs"] = wordGlyphs(p, body, r, t, size);
                                                   } @catch (NSException *exception) {
                                                       // Some malformed character maps only support word selections.
                                                   }
                                               }
                                               [words addObject:word];
                                           }
                                         }];
                    data = jsonData(@{
                        @"page" : @(page),
                        @"rotation" : @(rot),
                        @"label" : p.label ?: @"",
                        @"width" : @(size.width),
                        @"height" : @(size.height),
                        @"words" : words,
                        @"text" : body
                    });
                }
            }
            *is_error = 0;
            if (issue) {
                *is_error = 1;
                data = jsonData(@{@"error" : issue});
            }
            if (!data.length || data.length > INT_MAX)
                return NULL;
            void *result = malloc(data.length);
            if (!result)
                return NULL;
            memcpy(result, data.bytes, data.length);
            *length = (int)data.length;
            return result;
        } @catch (NSException *exception) {
            return NULL;
        }
    }
}
